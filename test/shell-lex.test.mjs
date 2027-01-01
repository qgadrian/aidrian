import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { aidrianArgs, assignsVariable, changesVariable, commandLines, lexCommand, lexHeredocs, lexInputs, lexPipeline, lexSteps, lexSubstitutions, quotedScalar, readGit, readInvocation, readShortOptions, sourceOf, walkCommands } from '../plugins/aidrian/lib/shell-lex.mjs';
import * as shellLex from '../plugins/aidrian/lib/shell-lex.mjs';

const texts = (line) => lexCommand(line).map((segment) => segment.map((token) => token.text));
const programOf = (line) => readInvocation(lexCommand(line)[0]).program;
const argsOf = (line) => readInvocation(lexCommand(line)[0]).args.map((token) => token.text);

for (const [command, kind, index, reason] of [
  ['echo hello', 'none', null], ['bash', 'stdin', null], ['bash -', 'stdin', null],
  ['bash --', 'stdin', null], ['bash - /dev/null', 'script', 1],
  ['bash -- /dev/null', 'script', 1], ['bash -s - /dev/null', 'stdin', null],
  ['bash -es marker', 'stdin', null], ['bash -s marker', 'stdin', null],
  ["bash -eo monitor -c 'echo inline'", 'inline', 3],
  ["bash +eo monitor -c 'echo inline'", 'inline', 3],
  ["bash -oe monitor -c 'echo inline'", 'inline', 3],
  ["bash -eO extglob -c 'echo inline'", 'inline', 3],
  ["bash +eO extglob -c 'echo inline'", 'inline', 3],
  ['bash -e script.sh', 'script', 1],
  ["bash -oo errexit nounset -c 'echo inline'", 'inline', 4],
  ["dash -oo errexit nounset -c 'echo inline'", 'inline', 4],
  ["bash -oO errexit extglob -c 'echo inline'", 'inline', 4],
  ["bash -Oo extglob errexit -c 'echo inline'", 'inline', 4],
  ["bash +oO errexit extglob -c 'echo inline'", 'inline', 4],
  ["zsh -eoerrexit -c 'echo inline'", 'inline', 2],
  ["zsh -oerrexit -c 'echo inline'", 'inline', 2],
  ["zsh +oerrexit -c 'echo inline'", 'inline', 2],
  ["ksh -eoerrexit -c 'echo inline'", 'inline', 2],
  ["ksh -oerrexit -c 'echo inline'", 'inline', 2],
  ["ksh +oerrexit -c 'echo inline'", 'inline', 2],
  ['zsh -onounset script.sh', 'script', 1],
  ['ksh -onounset script.sh', 'script', 1],
  ['bash -eo', 'stdin', null], ['bash +eo', 'stdin', null],
  ['bash -eO', 'stdin', null], ['bash +eO', 'stdin', null],
  ['dash -eo', 'stdin', null], ['dash +eo', 'stdin', null],
  ["sh -O extglob -c 'echo inline'", 'inline', 3],
  ["sh +O extglob -c 'echo inline'", 'inline', 3],
  ['bash -- -c code', 'script', 1], ['bash - -s code', 'script', 1],
  ['bash script -c code', 'script', 0], ["bash -c -- ''", 'inline', 2],
  ["bash -c - 'echo ok'", 'inline', 2], ["bash -c 'echo ok' -", 'inline', 1],
  ["bash -lc +O extglob -o pipefail -- ''", 'inline', 6],
  ["bash --noprofile --norc -c 'echo ok'", 'inline', 3],
  ['bash -c "$BODY"', 'inline', 1], ['flock /tmp/lock -c "$BODY"', 'inline', 1],
  ['bash "$MODE"', 'unknown', 0, 'dynamic-mode'],
  ['bash -c', 'unknown', null, 'missing-operand'],
  ['bash -o', 'stdin', null],
]) {
  test(`execution mode and borrowed operand: ${command}`, () => {
    const invocation = readInvocation(lexCommand(command)[0]);
    const before = structuredClone(invocation);
    const mode = shellLex.shellExecution(invocation);
    assert.equal(mode.kind, kind);
    assert.equal(mode.operand, index === null ? null : invocation.args[index]);
    assert.equal(mode.reason, reason);
    assert.equal(shellLex.readsShellInput(invocation), kind === 'stdin');
    assert.equal(shellLex.inlineShellOperand(invocation), kind === 'inline' ? mode.operand : null);
    assert.equal(shellLex.inlineShellCommand(invocation), kind === 'inline' ? mode.operand.text : null);
    assert.deepEqual(invocation, before);
  });
}

for (const carrier of ['sh', 'bash', 'flock /tmp/lock']) {
  for (const [spelling, dynamic] of [
    ['"echo \\$HOME"', false], ['"echo $HOME"', true],
    ['"echo \\`date\\`"', false], ['"echo `date`"', true],
    ['"echo \\\\$HOME"', true], ["'echo $HOME'", false],
    ['prefix"\\$HOME"', false], ['$ACTIVE"\\$HOME"', true],
  ]) {
    test(`escape provenance ${carrier} ${spelling}`, () => {
      const invocation = readInvocation(lexCommand(`${carrier} -c ${spelling}`)[0]);
      const token = shellLex.inlineShellOperand(invocation);
      assert.equal(token, invocation.args[1]);
      assert.equal(token.dynamic, dynamic);
      assert.equal(sourceOf(token), spelling);
    });
  }
}

for (const [prefix, inputs] of [['', [[]]], ["cat <<'A'; ", [['first\n'], []]]]) {
  test(`detached second or sole input retains its owner: ${prefix}`, () => {
    const first = prefix ? 'first\nA\n' : '';
    const line = `${prefix}<<'B'\n${first}rm protected\nB\nbash </dev/null`;
    assert.deepEqual(lexInputs(line).inputs, inputs);
    assert.deepEqual(walkCommands(line, '/w').find(row => row.invocation.program === 'bash').inputs, []);
  });
  test(`detached expanding second or sole input retains execution: ${prefix}`, () => {
    const first = prefix ? 'first\nA\n' : '';
    const line = `${prefix}<<B\n${first}$(rm protected)\nB\nbash </dev/null`;
    assert.deepEqual(lexSubstitutions(line), ['rm protected']);
    assert.ok(walkCommands(line, '/w').some(row => row.invocation.program === 'rm'));
  });
}

test('logical nested heredoc expansion and public coordinates use their own supplied strings', () => {
  const nested = 'cat <<INNER\ndata\nINNER\nprintf x > protected\n';
  const logical = `$(cat <<INNER\ndata\nINNER\nprintf x > protected\n)\n`;
  const physical = logical.replace(/^/gmu, '\t').slice(0, -1);
  const line = `echo 🧭; cat <<-OUTER\n${physical}OUTER\ncat <<-OUTER\n${physical.replace(/^\t/gmu, '\t\t')}OUTER`;
  assert.deepEqual(lexSubstitutions(line), [nested, nested]);
  const bodies = lexInputs(line).inputs.flat();
  assert.deepEqual(bodies, [logical, logical]);
  for (const body of bodies) {
    const projection = lexPipeline(body);
    assert.equal(projection.spans[0][0], 0);
    assert.equal(sourceOf(projection.segments[0][0]), body.trimEnd());
  }
  const root = lexPipeline(line);
  assert.equal(sourceOf(root.segments[0][1]), '🧭');
  assert.equal(line.slice(...root.spans[0]), 'echo 🧭');
});

test('unknown mode retains unread evidence without fabricated children or losing outer actions', () => {
  const rows = walkCommands('bash "$MODE" <<\'EOF\'\nrm hidden\nEOF\nrm visible', '/w');
  assert.ok(rows.find(row => row.invocation.program === 'bash').unread);
  assert.deepEqual(rows.filter(row => row.invocation.program === 'rm').map(row => row.invocation.args[0].text), ['visible']);
  assert.ok(walkCommands('bash "$MODE"', '/w')[0].unread);
});

test('equal nested logical occurrences remain separate through recursive tab stripping', () => {
  const body = "cat <<-INNER\n$(printf '🧭')\nINNER\n";
  const outer = `$(${body})\n`;
  const physical = tabs => outer.replace(/^/gmu, tabs).slice(0, -tabs.length);
  const command = `cat <<-A\n${physical('\t')}A\ncat <<-B\n${physical('\t\t')}B`;
  assert.deepEqual(lexSubstitutions(command), [body, body]);
  const rows = walkCommands(command, '/w');
  const prints = rows.filter(row => row.invocation.program === 'printf');
  assert.equal(prints.length, 2);
  assert.notEqual(prints[0].segment, prints[1].segment);
  for (const row of prints) {
    assert.equal(row.line, "printf '🧭'");
    assert.equal(sourceOf(row.invocation.args[0]), "'🧭'");
    assert.deepEqual(lexPipeline(row.line).spans, [[0, row.line.length]]);
  }
  assert.deepEqual(lexInputs(command).inputs, [[outer], [outer]]);
});

for (const [command, index, text, dynamic] of [
  ['sh -c "echo $BODY"', 1, 'echo $BODY', true],
  ['bash -lc "echo $BODY"', 1, 'echo $BODY', true],
  ['flock /tmp/lock -c "echo $BODY"', 1, 'echo $BODY', true],
  ["sh -c 'echo $BODY'", 1, 'echo $BODY', false],
  ["flock /tmp/xargs -c 'echo $BODY'", 1, 'echo $BODY', false],
  ["sh -c -o 'echo $BODY' \"echo $BODY\" 'echo $BODY'", 3, 'echo $BODY', true],
  ["sh -c -o \"echo $BODY\" 'echo $BODY' \"echo $BODY\"", 3, 'echo $BODY', false],
  ["sh -c -- 'echo $BODY' \"$ARG\"", 2, 'echo $BODY', false],
  ["bash -lc +O extglob -o pipefail -- '' \"$ARG\"", 6, '', false],
  ['sh -c', null, null, null],
  ['sh -c -o pipefail', null, null, null],
  ['echo -c hello', null, null, null],
]) {
  test(`inline operand exposes exact normalized token without changing text: ${command}`, () => {
    const invocation = readInvocation(lexCommand(command)[0]);
    const before = structuredClone(invocation);
    const originals = [...invocation.args];
    const sources = originals.map(sourceOf);
    assert.equal(shellLex.inlineShellCommand(invocation), text);
    assert.equal(typeof shellLex.inlineShellOperand, 'function', 'metadata selector is a public API');
    const operand = shellLex.inlineShellOperand(invocation);
    assert.equal(operand, index === null ? null : originals[index]);
    if (operand !== null) {
      assert.equal(operand.dynamic, dynamic);
      assert.equal(sourceOf(operand), sources[index]);
    }
    assert.deepEqual(invocation, before);
    invocation.args.forEach((token, i) => assert.equal(token, originals[i]));
  });
}

for (const [first, second, substitutions] of [
  ['A', 'B', ['one', 'two']], ["'A'", 'B', ['two']], ['A', "'B'", ['one']],
]) {
  test(`pending heredocs retain declaration order and independent quoting: ${first} ${second}`, () => {
    const line = `cat 3<<${first} <<${second}\n# $(one)\nA\n# $(two)\nB\necho done`;
    assert.deepEqual(lexInputs(line).inputs, [['# $(one)\n', '# $(two)\n'], []]);
    assert.deepEqual(lexSubstitutions(line), substitutions);
    assert.deepEqual(texts(line), [['cat'], ['echo', 'done']]);
    assert.deepEqual(walkCommands(line, '/w').find(row => row.invocation.program === 'cat').heredocs, [
      { body: '# $(one)\n', expands: first === 'A', fd: '3' },
      { body: '# $(two)\n', expands: second === 'B' },
    ]);
  });
}

for (const [mode, prefix, suffix] of [
  ['<<', ' ', ''], ['<<', '\t', ''], ['<<', '', ' '], ['<<', '', '\t'],
  ['<<-', ' ', ''], ['<<-', ' \t', ''], ['<<-', '', ' '],
]) {
  test(`heredoc delimiter is exact in ${mode}: ${JSON.stringify([prefix, suffix])}`, () => {
    const body = `${prefix}EOF${suffix}\n# $(visible)\n`;
    const line = `cat ${mode}EOF\n${body}EOF\necho after`;
    assert.deepEqual(lexInputs(line).inputs, [[body], []]);
    assert.deepEqual(lexSubstitutions(line), ['visible']);
    assert.deepEqual(texts(line), [['cat'], ['echo', 'after']]);
  });
  test(`nested heredoc delimiter is exact in ${mode}: ${JSON.stringify([prefix, suffix])}`, () => {
    const body = `cat ${mode}EOF\n${prefix}EOF${suffix}\n) # body, not the closing parenthesis\nEOF\n`;
    const line = `echo "$(${body})"; after`;
    assert.deepEqual(lexSubstitutions(line), [body]);
    assert.deepEqual(texts(line).at(-1), ['after']);
    assert.equal(sourceOf(lexCommand(line)[0][1]), `"$(${body})"`);
  });
}

test('tab-stripped bodies retain raw substitution offsets and independent modes', () => {
  const line = "cat <<-A <<-'B' <<<word\n\t\t$(one)\n\tA\n\t$(literal)\n\tB\nafter";
  assert.deepEqual(lexInputs(line).inputs, [['$(one)\n', '$(literal)\n', 'word'], []]);
  assert.deepEqual(lexSubstitutions(line), ['one']);
  assert.deepEqual(texts(line), [['cat', '<<<', 'word'], ['after']]);
});

for (const [mode, delimiter, close] of [
  ['<<', "'END HERE'", 'END HERE'], ['<<-', "E'O'F", '\tEOF'],
  ['<<-', '\\EOF', '\tEOF'], ['<<-', '"EOF"', '\tEOF'],
]) {
  test(`nested heredoc mode and quoted delimiter: ${mode}${delimiter}`, () => {
    const body = `cat ${mode}${delimiter}\n\t) # $(literal)\n${close}\n`;
    assert.deepEqual(lexSubstitutions(`echo "$(${body})"; after`), [body]);
    assert.deepEqual(lexSubstitutions(body), []);
    assert.deepEqual(lexInputs(body).inputs, [[mode === '<<-' ? ') # $(literal)\n' : '\t) # $(literal)\n']]);
  });
}

test('nested pending bodies finish before the outer substitution closes', () => {
  const body = "cat <<A <<-'B'\n)\nA\n\t# ) $(literal)\n\tB\n";
  assert.deepEqual(lexSubstitutions(`echo "$(${body})"; after`), [body]);
  assert.deepEqual(lexInputs(body).inputs, [[')\n', '# ) $(literal)\n']]);
  assert.deepEqual(lexSubstitutions(body), []);
});

for (const { name, body, inputs, commands, following } of [
  {
    name: 'active closing parenthesis in the second pending body',
    body: "cat <<'A' <<'B'\nfirst\nA\n)\nB\nrm .aidrian/config.json\n",
    inputs: [['first\n', ')\n'], []],
    commands: [['cat'], ['rm', '.aidrian/config.json']],
    following: ['echo', 'after'],
  },
  {
    name: 'space-prefixed false delimiter before a body parenthesis',
    body: "cat <<'EOF'\n EOF\n)\nEOF\nrm .aidrian/config.json\n",
    inputs: [[' EOF\n)\n'], []],
    commands: [['cat'], ['rm', '.aidrian/config.json']],
    following: ['echo', 'after'],
  },
  {
    name: 'tab-stripped delimiter before the outer close and following write',
    body: "cat <<-'EOF'\n\tliteral )\n\tEOF\n",
    inputs: [['literal )\n']],
    commands: [['cat']],
    following: ['rm', '.aidrian/config.json'],
  },
]) {
  test(`nested boundary keeps the complete substitution and following commands: ${name}`, () => {
    const quoted = `"$(${body})"`;
    const line = `echo ${quoted}; ${following.join(' ')}`;
    assert.deepEqual(lexSubstitutions(line), [body], 'complete outer substitution, not an early close or swallowed tail');
    assert.equal(sourceOf(lexCommand(line)[0][1]), quoted, 'raw outer token ends at its own closing quote');
    assert.deepEqual(texts(line).slice(1), [following], 'following command remains outside the substitution');
    assert.deepEqual(lexInputs(body).inputs, inputs, 'each declared body keeps its exact logical identity');
    assert.deepEqual(texts(body), commands, 'only commands after the final delimiter execute inside');
    assert.deepEqual(lexSteps(line).map(({ substitutions }) => substitutions), [[body], []]);
  });
}

test('nested delimiter-parenthesis accommodation is exact and strips only permitted tabs', () => {
  for (const [mode, close] of [['<<', 'EOF'], ['<<-', '\tEOF']]) {
    const body = `cat ${mode}EOF\nbody )\n${close}`;
    assert.deepEqual(lexSubstitutions(`echo "$(${body})"; after`), [body]);
  }
  const body = 'cat <<EOF\n EOF) not a terminator\nbody )\nEOF\n';
  assert.deepEqual(lexSubstitutions(`echo "$(${body})"; after`), [body]);
  assert.deepEqual(lexInputs('cat <<EOF\nEOF)\ndata\nEOF').inputs, [['EOF)\ndata\n']]);
});

test('empty pending bodies, unclosed tails and execution-order steps preserve opener inputs', () => {
  assert.deepEqual(lexInputs('cat <<A <<B\nA\nB\nafter').inputs, [['', ''], []]);
  assert.deepEqual(lexInputs('cat <<A <<B\nA\nremaining\n').inputs, [['', 'remaining\n']]);
  assert.deepEqual(texts('cat <<A <<B\nA\nremaining\n'), [['cat']]);
  const line = 'cat <<A <<B; cd /tmp\n$(one)\nA\n$(two)\nB';
  assert.deepEqual(lexInputs(line).inputs, [['$(one)\n', '$(two)\n'], []]);
  assert.deepEqual(lexSteps(line).map(({ segment, substitutions }) => [segment.map(t => t.text), substitutions]),
    [[['cat'], []], [['cd', '/tmp'], ['one', 'two']]]);
  assert.deepEqual(lexSteps('<<A <<B\n$(one)\nA\n$(two)\nB').map(({ segment, substitutions }) => [segment, substitutions]),
    [[[], ['one', 'two']]]);
});

test('quotes, escapes, and substitutions: text without quotes, and dynamic when it may expand', () => {
  assert.deepEqual(lexCommand(`echo 'a $b' "c d" e\\ f`), [[
    { text: 'echo', dynamic: false },
    { text: 'a $b', dynamic: false },
    { text: 'c d', dynamic: false },
    { text: 'e f', dynamic: false },
  ]]);
  assert.deepEqual(lexCommand('echo "$HOME" $(pwd) `id` *.md').flat().map((token) => token.dynamic), [false, true, true, true, true]);
  assert.deepEqual(texts('python3 -c "print(f\\"{x:>9}\\")"'), [['python3', '-c', 'print(f"{x:>9}")']], 'an escaped quote does not close');
});

test('a word token keeps its source as written, quotes and escapes included, which its text drops', () => {
  const sources = (line) => lexCommand(line).flat().map(sourceOf);
  assert.deepEqual(sources(`gh api "a/\${X//["^"0-9]/}" 'b c' d\\ e x"\$y"z $(id) 2>/dev/null`),
    ['gh', 'api', '"a/${X//["^"0-9]/}"', "'b c'", 'd\\ e', 'x"$y"z', '$(id)', null, '/dev/null']);
  assert.deepEqual(sources('a "b\nc'), ['a', '"b\nc'], 'an unclosed quote runs to the end');
  assert.deepEqual(sources('a;b|c # d'), ['a', 'b', 'c']);
  assert.equal(sourceOf({ text: 'x', dynamic: false }), null, 'a token the lexer did not make has none');
});

test('quotedScalar takes a quoted expansion for one word, never a list expansion in any spelling, nor an unquoted one', () => {
  const word = (line) => quotedScalar(readInvocation(lexCommand(`echo ${line}`)[0]).args[0]);
  for (const one of ['"$B"', '"${B}"', '"a$B"', '"${B:-x}"', '"$(cat f)"']) assert.equal(word(one), true, one);
  for (const list of ['"$@"', '"${@}"', '"${@:2}"', '"$*"', '"${*}"', '"${A[@]}"', '"${A[*]}"', '"${A[@]:1}"', '"${!A@}"', '"${!A*}"', '"${!A[@]}"', '$B', '"$B"*', 'plain']) {
    assert.equal(word(list), false, list);
  }
});

test('lexPipeline records the operator that ended each segment, and a newline never eats a pending one', () => {
  assert.deepEqual(lexPipeline('a && b').separators, ['&&', null]);
  assert.deepEqual(lexPipeline('a | b').separators, ['|', null]);
  assert.deepEqual(lexPipeline('a ; b').separators, [';', null]);
  assert.deepEqual(lexPipeline('a || b').separators, ['||', null]);
  assert.deepEqual(lexPipeline('a |& b').separators, ['|&', null], "bash's `2>&1 |`, one operator");
  assert.deepEqual(lexPipeline('a & b').separators, ['&', null], 'and a bare & is still asynchronous');
  assert.deepEqual(lexPipeline('a |&\nb').separators, ['|&', null], 'a pipeline continues across a newline too');

  assert.deepEqual(lexCommand('echo hi # && rm -rf /'), [[{ text: 'echo', dynamic: false }, { text: 'hi', dynamic: false }]]);
  assert.deepEqual(lexPipeline('echo hi # && rm -rf /').separators, [null]);
  assert.equal(lexCommand('echo hi # a note\necho bye').length, 2, 'the comment ends at the line, not the command');
  assert.deepEqual(texts('cat file#1.txt'), [['cat', 'file#1.txt']], 'mid-word a # is an ordinary character');
  assert.deepEqual(texts("echo '# quoted'"), [['echo', '# quoted']]);

  assert.deepEqual(lexPipeline('a &\nb').separators, ['&', null], 'still backgrounded');
  assert.deepEqual(lexPipeline('a &\n').separators, ['&'], 'and at the very end');
  assert.deepEqual(lexPipeline('a ;\nb').separators, [';', null]);
  assert.deepEqual(lexPipeline('a &&\nb').separators, ['&&', null], 'a newline after an operator continues the line');
  assert.deepEqual(lexPipeline('a ||\n\nb').separators, ['||', null]);
  assert.deepEqual(lexPipeline('a |\nb').separators, ['|', null]);
  assert.deepEqual(lexPipeline('a\nb').separators, ['\n', null], 'a bare newline still ends the list');

  assert.deepEqual(lexPipeline('a &>/tmp/x').separators, [null], '&> redirects both streams; it never splits a list');
  assert.deepEqual(texts('a &>/tmp/x'), [['a', '&>', '/tmp/x']]);
  assert.deepEqual(texts('a &>>/tmp/x'), [['a', '&>>', '/tmp/x']]);
  assert.equal(readInvocation(lexCommand('a &>/tmp/x')[0]).args.length, 0, 'the target is not an argument');
});

test('redirections: an fd prefix belongs to the operator, and 2>&1 is a descriptor, not a path', () => {
  const [segment] = lexCommand('node build.mjs 2>&1 > out.txt');
  assert.deepEqual(segment.map((token) => token.text), ['node', 'build.mjs', '>', '&1', '>', 'out.txt']);
  assert.equal(segment[3].fdDup, true);
  assert.deepEqual(argsOf('node build.mjs 2>&1 > out.txt'), ['build.mjs']);
});

test('a redirection keeps the descriptor it names, numbered or named, and a heredoc the one it feeds', () => {
  const [segment] = lexCommand('cat 2> err.txt {log}>> log.txt > out.txt 0<<<x');
  assert.deepEqual(segment.map(({ text, fd }) => [text, fd]), [['cat', undefined], ['>', '2'], ['err.txt', undefined], ['>>', '{log}'],
    ['log.txt', undefined], ['>', undefined], ['out.txt', undefined], ['<<<', '0'], ['x', undefined]]);
  assert.deepEqual(argsOf('cat {log}> log.txt'), [], 'a named descriptor is not an argument');
  const [entry] = walkCommands("gh pr create -F - 3<<'EOF'\nbody\nEOF", '/work');
  assert.deepEqual(entry.heredocs, [{ body: 'body\n', expands: false, fd: '3' }]);
  assert.deepEqual(walkCommands("cat <<'EOF'\nbody\nEOF", '/work')[0].heredocs, [{ body: 'body\n', expands: false }], 'none written, none kept');
});

// The credential-store guard cuts these ranges out of the raw command (lib/handoff-guard.mjs dataBodiesCut), so each
// must hold exactly the bytes between the delimiter's line and the terminator line, in the command's own coordinates:
// a `<<-` body keeps its leading tabs there, which its `body` view strips.
test('a heredoc record carries its body range and its delimiter word as written, in the raw command', () => {
  const ranged = (command) => lexHeredocs(command).heredocs.map(({ range: [from, to], word: [start, end] }) => [command.slice(from, to), command.slice(start, end)]);
  assert.deepEqual(ranged("cat > out.json <<'EOF'\n{\"a\": 1}\n  two\nEOF\n"), [['{"a": 1}\n  two\n', "'EOF'"]]);
  const tabbed = "cat > out.json <<-'EOF'\n\tone\n\t\ttwo\n\tEOF";
  assert.deepEqual(ranged(tabbed), [['\tone\n\t\ttwo\n', "'EOF'"]]);
  assert.equal(lexHeredocs(tabbed).heredocs[0].body, 'one\ntwo\n', 'the body view strips the tabs the range keeps');
  assert.deepEqual(ranged('cat <<"A" > a 3<<\\B\nfirst\nA\nsecond\nB\n'), [['first\n', '"A"'], ['second\n', '\\B']]);
  assert.deepEqual(ranged("cat <<'E'OF\nx\nEOF"), [['x\n', "'E'OF"]], 'a partly quoted word is kept as written');
  const open = "cat <<'EOF'\nno end";
  assert.deepEqual(lexHeredocs(open).heredocs[0].range, [12, open.length], 'with no terminator the range runs to the end');
});

test('a heredoc body is data; the lines after it are commands', () => {
  assert.deepEqual(texts("cat > /tmp/out.md <<'EOF'\nrm -rf src\nEOF\ngit status"), [['cat', '>', '/tmp/out.md'], ['git', 'status']]);
  assert.deepEqual(texts('read -r x <<<"$v"\ngit push'), [['read', '-r', 'x', '<<<', '$v'], ['git', 'push']]);
  assert.deepEqual(texts("cat <<< 'x'\ngit push"), [['cat', '<<<', 'x'], ['git', 'push']]);
  assert.deepEqual(texts('cat <<<x\ncat <<EOF\nrm -rf /\nEOF\necho done'), [['cat', '<<<', 'x'], ['cat'], ['echo', 'done']]);
  assert.deepEqual(argsOf('grep -c a <<<"$v"'), ['-c', 'a'], 'a here-string word is not an argument');
});

test('lexInputs gives each segment the heredoc bodies and here-strings it reads, the body to the segment that opened it', () => {
  const { segments, inputs } = lexInputs("python3 - <<'EOF' | tee out\nprint(1)\nEOF\ncat <<A <<<\"word\"\nbody a\nA\nls");
  assert.deepEqual(segments.map((segment) => segment[0].text), ['python3', 'tee', 'cat', 'ls']);
  assert.deepEqual(inputs, [['print(1)\n'], [], ['body a\n', 'word'], []]);
});

test('lexSubstitutions returns the substitutions that run, and none that are only text', () => {
  assert.deepEqual(lexSubstitutions('echo $(a) `b` "$(c) `d`"'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(lexSubstitutions('x=$(a $(b))'), ['a $(b)'], 'a nested body is returned once, as the outer one');
  assert.deepEqual(lexSubstitutions('cat <<EOF\n$(a) `b`\nEOF'), ['a', 'b'], 'an unquoted heredoc expands');
  assert.deepEqual(lexSubstitutions("echo '$(a)' \\$(b) # $(c)"), [], 'single quotes, an escape and a comment do not');
  for (const delimiter of ["'EOF'", '"EOF"', '\\EOF', "E'O'F"]) {
    assert.deepEqual(lexSubstitutions(`cat <<${delimiter}\n$(a)\nEOF`), [], `<<${delimiter} does not expand`);
  }
  assert.deepEqual(lexSubstitutions('cat <<<"$(a)"\necho $(b)'), ['a', 'b'], 'a here-string expands, and the lines after it run');
  assert.deepEqual(lexSubstitutions("cat <<<'$(a)'"), [], 'a single-quoted here-string word is text');
  assert.deepEqual(lexSubstitutions('diff <(a) >(b)'), ['a', 'b'], 'a process substitution runs its body');
});

test('a substitution ends at its own `)`, not at one in quotes, a comment, or a heredoc body', () => {
  // A commit message with an unbalanced `)` and a code span: none of it reads as commands.
  const message = "git commit -m \"$(cat <<'EOF'\nfix: a) the first\nnever `git push --no-verify`\nEOF\n)\"";
  assert.deepEqual(lexSubstitutions(message), ["cat <<'EOF'\nfix: a) the first\nnever `git push --no-verify`\nEOF\n"]);
  assert.deepEqual(texts("x=$(cat <<'EOF'\na) note\ngit push\nEOF\n) && b"), [['x=$'], ['b']]);
  assert.deepEqual(lexSubstitutions('x=$(echo ")" \')\' \\) `echo )` "$(echo ")")") && b'), ['echo ")" \')\' \\) `echo )` "$(echo ")")"']);
  assert.deepEqual(lexSubstitutions('x=$(a # b)\n) && c'), ['a # b)\n'], 'a `)` in a comment is the comment`s');
  assert.deepEqual(texts('x=$(cat <<EOF\nhi)\nEOF) && b'), [['x=$'], ['b']], 'a delimiter followed by `)` ends the body there');
  assert.deepEqual(texts('x=$((1 + (2))) && b'), [['x=$'], ['b']]);
  assert.deepEqual(lexSubstitutions('x=$(cat <<<")"\necho hi\n) && b'), ['cat <<<")"\necho hi\n'], 'a here-string is no heredoc');
  assert.deepEqual(lexSubstitutions("x=$(cat <<'EOF'\nnever closed"), ["cat <<'EOF'\nnever closed"]);
});

test('a double-quoted string ends after the substitution it holds, not at a quote inside it', () => {
  assert.deepEqual(texts('a "$(b "c; d")" e; f'), [['a', '$(b "c; d")', 'e'], ['f']]);
  assert.deepEqual(texts('a "x `b "c; d"` y" e; f'), [['a', 'x `b "c; d"` y', 'e'], ['f']]);
  assert.deepEqual(texts('a "$(b "it\'s")"; c'), [['a', '$(b "it\'s")'], ['c']]);
  assert.deepEqual(texts('a "$(b $\'it\\\'s\')"; c').map(([word]) => word), ['a', 'c'], 'an escaped quote in $\'…\'');
  for (const word of ["\\$'C:\\'", "$$'C:\\'"]) assert.deepEqual(texts(`a "$(b ${word})"; c`).at(-1), ['c'], `plain quotes: ${word}`);
  for (const word of ['$((1 << 2\n))', '$(b $((1 << 2\n)))', '$(b $((1)) <<E\n)"\nE\n)']) assert.deepEqual(texts(`a "${word}"; c`).at(-1), ['c'], word);
  assert.deepEqual(lexSubstitutions('a "$(b "$(c)")" $(d)'), ['b "$(c)"', 'd']);
  assert.deepEqual(commandLines('a "$(b "$(c)")"'), ['a "$(b "$(c)")"', 'b "$(c)"', 'c']);
  assert.deepEqual(sourceOf(lexCommand('a "$(b "c")"d')[0][1]), '"$(b "c")"d');
});

test('a cd in a timed subshell moves no command after it, and a timed cd does', () => {
  const folderOf = (line) => walkCommands(line, '/a').at(-1).folder;
  for (const line of ['(cd /x) && gh pr view', 'time (cd /x) && gh pr view', 'time -p ( cd /x ) && gh pr view']) assert.notEqual(folderOf(line), '/x', line);
  assert.equal(folderOf('time cd /x && gh pr view'), '/x');
});

test('nested parentheses that prove no arithmetic are read in bounded work', () => {
  const { user } = process.cpuUsage();
  lexCommand(`a "${'$(( '.repeat(60)}x${') )'.repeat(60)}"; b`);
  lexCommand(`a ${'$(( '.repeat(60)}x`);
  assert.ok(process.cpuUsage().user - user < 1e6, 'under a second of processor time');
});

test('a backtick body ends at its own backtick, and the shell drops its backslashes before a nested one opens', () => {
  for (const word of ['"`b \\`c\\` `"', '`b \\`c\\` `', '"$(e `b \\`c\\` `)"']) {
    const command = `a ${word}; d`;
    assert.equal(lexCommand(command).at(-1)[0].text, 'd', command);
    assert.ok(commandLines(command).includes('c'), command);
  }
});

test('commandLines lists the line, then every substitution that runs, nested ones included', () => {
  assert.deepEqual(commandLines('a $(b `c`) "$(d)" <(e)'), ['a $(b `c`) "$(d)" <(e)', 'b `c`', 'c', 'd', 'e']);
  assert.deepEqual(commandLines("a '$(b)' # $(c)"), ["a '$(b)' # $(c)"]);
  const deep = (depth) => (depth === 0 ? 'x' : `$(${deep(depth - 1)})`);
  assert.equal(commandLines(deep(6)).at(-1), 'x', 'six levels are read');
  assert.equal(commandLines(deep(7)).at(-1), '$(x)', 'and no more');
});

test('lexSteps gives each segment, in order, the substitutions that run as part of it', () => {
  const steps = (line) => lexSteps(line).map(({ segment, substitutions }) => [segment.map((token) => token.text).join(' '), substitutions]);
  assert.deepEqual(steps('a $(b); c "$(d)" <(e) && f'), [['a $', ['b']], ['c $(d) < (e)', ['d', 'e']], ['f', []]]);
  assert.deepEqual(steps('x=$(cd /tmp $(y)) | z'), [['x=$', ['cd /tmp $(y)']], ['z', []]], 'a nested one stays in its body');
  assert.deepEqual(steps('cat <<EOF; cd /tmp\n$(rm a)\nEOF'), [['cat', []], ['cd /tmp', ['rm a']]], 'a heredoc runs before the next segment');
  assert.deepEqual(steps('<<EOF\n$(rm a)\nEOF'), [['', ['rm a']]], 'one with no segment comes last, with an empty one');
});

test('readInvocation peels the wrappers that return the wrapped command`s status', () => {
  assert.equal(programOf('command grep -c x f'), 'grep');
  assert.equal(programOf('env grep -c x f'), 'grep');
  assert.equal(programOf('env FOO=1 BAR=2 grep -c x f'), 'grep', 'assignments the wrapper carries');
  assert.equal(programOf('env -u LANG grep -c x f'), 'grep', 'a value-taking wrapper flag');
  assert.equal(programOf('env -i -- grep -c x f'), 'grep', 'an explicit end of flags');
  assert.equal(programOf('timeout 30 grep -c x f'), 'grep', 'timeout`s positional duration');
  assert.equal(programOf('nohup nice -n 10 grep -c x f'), 'grep', 'nested wrappers');
  assert.equal(programOf('sudo env command /usr/bin/grep -c x f'), 'grep', 'and a path at the end of them');
  assert.deepEqual(argsOf('command grep -c x f'), ['-c', 'x', 'f'], 'the wrapped command`s own arguments');
  assert.equal(programOf('rtk git status'), 'git', 'the rtk proxy');
  assert.equal(programOf('rtk proxy git status'), 'git');

  assert.equal(programOf('git commit -m hi'), 'git', 'an ordinary command is untouched');
  assert.equal(programOf('timeout grep -c x f'), '-c', 'the duration is taken by position');
  assert.equal(programOf('envsubst < in'), 'envsubst', 'a program whose name merely starts with env');

  // Option arity is per wrapper: `-i` takes a value for stdbuf and is a switch for env.
  assert.equal(programOf('env -i rm package.json'), 'rm');
  assert.equal(programOf('stdbuf -i 0 grep x f'), 'grep');
  assert.equal(programOf('stdbuf -i0 -oL grep x f'), 'grep', 'an attached value is one token');
  assert.equal(programOf('sudo -u root rm x'), 'rm');
  assert.equal(programOf('sudo -uroot rm x'), 'rm');
  // A cluster of switches may end in an option that takes the next word, as getopt reads it.
  assert.equal(programOf('sudo -nu root rm x'), 'rm');
  assert.equal(programOf('sudo -nuroot rm x'), 'rm');
  assert.equal(programOf('timeout -vs KILL 5 rm x'), 'rm');
  assert.equal(programOf('exec -cla name rm x'), 'rm');
  assert.equal(programOf('env -iu LANG rm x'), 'rm');

  assert.equal(programOf('! rm package.json'), 'rm');
  assert.equal(readInvocation(lexCommand('! rm package.json')[0]).negated, true);
  assert.equal(readInvocation(lexCommand('! env -i rm x')[0]).negated, true, 'ahead of the wrappers');
  assert.equal(readInvocation(lexCommand('rm package.json')[0]).negated, false);

  assert.equal(programOf('time rm package.json'), 'rm');
  assert.equal(programOf('time -p rm package.json'), 'rm');
  assert.equal(programOf('/usr/bin/time -o out rm x'), 'time', 'the external binary is not peeled');
  assert.equal(programOf('env - rm package.json'), 'rm', 'env`s bare dash implies -i');
  assert.equal(programOf('sudo -D /tmp rm package.json'), 'rm');
  assert.equal(programOf('sudo -h host rm package.json'), 'rm');
  for (const duration of ['30', '30s', '.5', '1.5', '1e2', '1E2', '1.5e-3', 'inf', 'infinity', '+1', '0x1p2']) {
    assert.equal(programOf(`timeout ${duration} rm package.json`), 'rm', duration);
  }

  assert.equal(programOf('builtin rm package.json'), 'builtin', 'builtin runs shell builtins only');
  assert.equal(programOf('exec rm package.json'), 'rm');
});

test('readInvocation reads the command inside a subshell, a brace group, if, and while, and past a `!`', () => {
  const programs = (line) => lexCommand(line).map((segment) => readInvocation(segment).program);
  assert.equal(programOf('(git commit --amend)'), 'git', 'a subshell');
  assert.deepEqual(argsOf('(git commit --amend)'), ['commit', '--amend'], 'its `)` is no part of the last word');
  assert.deepEqual(argsOf('( git commit --amend )'), ['commit', '--amend']);
  assert.deepEqual(programs('(cd x && git commit --no-verify)'), ['cd', 'git']);
  assert.deepEqual(argsOf('git commit -m "fix (x)"'), ['commit', '-m', 'fix (x)'], 'a word keeps the `)` it opened');
  assert.deepEqual(programs('{ rm f; }'), ['rm', ''], 'a brace group');
  assert.deepEqual(programs('if test -f x; then git commit -n; elif y; then z; else rm f; fi'), ['test', 'git', 'y', 'z', 'rm', '']);
  assert.deepEqual(programs('while read -r f; do rm "$f"; done < list'), ['read', 'rm', '']);
  assert.deepEqual(programs('until x; do y; done'), ['x', 'y', '']);
  assert.equal(programOf('if ! grep -q x f; then y; fi'), 'grep', 'a `!` after a reserved word');
  assert.equal(readInvocation(lexCommand('if ! grep -q x f; then y; fi')[0]).negated, true);
  assert.equal(programOf('! (git commit --amend)'), 'git', 'a `!` before a subshell');
  assert.equal(programOf('echo done'), 'echo', 'a reserved word after the command is an argument');
});

test('readInvocation names the word the shell looks up as an alias, where it looks one up', () => {
  const aliasWords = (line) => lexCommand(line).map((segment) => readInvocation(segment).aliasWord);
  const looked = [
    'rm x', '(rm x)', 'coproc rm x', 'coproc JOB { rm x', '( rm x )', '{ rm x', '! rm x', 'if rm x', 'then rm x', 'do rm x', 'FOO=1 rm x', 'A=1 B="$c" rm x', '(FOO=1 rm x)',
    'time rm x', 'time -p rm x', 'nocorrect rm x', '! time rm x', 'a) rm x', 'a ) rm x', 'case $v in a) rm x', 'f() { rm x', 'f () { rm x', 'function f { rm x',
    'rm "$f"', 'rm >log x', 'A="(" rm x',
  ];
  for (const line of looked) assert.deepEqual(aliasWords(line), ['rm'], line);
  const skipped = [
    "'rm' x", '"rm" x', '\\rm x', 'r\\m x', 'r""m x', '(\\rm x)', '("rm" x)', '$RM x', '$(which rm) x', 'command rm x', 'env rm x', 'env FOO=1 rm x', "env -S 'rm x'",
    'sudo rm x', 'doas rm x', 'exec rm x', 'builtin command rm x', 'noglob rm x', '- rm x', 'rtk rm x', 'rtk proxy rm x', 'nice rm x', 'nohup rm x', 'timeout 5 rm x',
    'for rm in a b', 'do for rm in a b', 'stdbuf -oL rm x', 'setsid rm x', 'caffeinate rm x', 'flock /l rm x', "flock /l -c 'rm x'", '((rm += 1))', '((rm = 1))', '\\time rm x', "'nocorrect' rm x", 'time command rm x', 'tools=(cp rm mv)', 'FOO=1', '',
  ];
  for (const line of skipped) assert.ok(aliasWords(line).every((word) => word === null), line);
  assert.deepEqual(aliasWords('/bin/rm x; echo rm; xargs rm'), ['/bin/rm', 'echo', 'xargs'], 'the word as written, whatever it runs');
  assert.equal(readInvocation([{ text: 'rm', dynamic: false }]).aliasWord, null, 'a token with no known source');
  assert.equal(programOf('for f in rm b'), 'f', 'the name stays the program, so no list item is one');
});

test('env -S carries a command line, and its later words are that command`s arguments', () => {
  assert.equal(programOf("env -S 'rm /repo/package.json'"), 'rm');
  assert.deepEqual(argsOf("env -S 'rm' package.json"), ['package.json']);
  assert.deepEqual(argsOf('env --split-string="rm" package.json'), ['package.json']);
  assert.equal(programOf('env --split-string="rm /repo/package.json"'), 'rm');
  assert.equal(programOf('env -S "$CMD"'), '', 'a dynamic value names no program');
  assert.equal(programOf("env -S'rm /repo/package.json'"), 'rm', 'a value attached to -S');
  assert.deepEqual(argsOf("env -vS 'rm' package.json"), ['package.json'], 'and -S at the end of a cluster');
});

test('a wrapper that changes directory reports it, and nested changes compose', () => {
  const chdirOf = (line) => readInvocation(lexCommand(line)[0]).chdir?.text ?? null;
  assert.equal(chdirOf('env -C /src rm ../x'), '/src');
  assert.equal(chdirOf('env --chdir=/src rm ../x'), '/src');
  assert.equal(chdirOf('env -C/src rm ../x'), '/src');
  assert.equal(chdirOf('env -iC /src rm ../x'), '/src', 'at the end of a cluster');
  assert.equal(chdirOf('env -iC/src rm ../x'), '/src', 'attached inside a cluster');
  assert.equal(chdirOf('sudo -D /src rm ../x'), '/src');
  assert.equal(chdirOf('env -C src env -C lib rm ../../x'), 'src/lib');
  assert.equal(chdirOf('env -C src env -C /abs rm ../x'), '/abs', 'an absolute inner directory replaces the outer');
  assert.equal(chdirOf('env -C src --split-string="rm x"'), 'src', 'and composes with a command carried by -S');
  assert.equal(chdirOf('rm x'), null);
});

test('readShortOptions reads one word as getopt does: switches up to the option that takes a value', () => {
  const values = new Set(['-e', '-f']);
  assert.deepEqual(readShortOptions('-nE', values), { options: ['-n', '-E'], value: null });
  assert.deepEqual(readShortOptions('-es/a/b/', values), { options: ['-e'], value: { option: '-e', attached: 's/a/b/' } });
  assert.deepEqual(readShortOptions('-nf', values), { options: ['-n', '-f'], value: { option: '-f', attached: null } }, 'the next word');
  assert.deepEqual(readShortOptions('-ie', values, new Set(['-i'])), { options: ['-i'], value: { option: '-i', attached: 'e' } }, 'only the rest');
  assert.deepEqual(readShortOptions('-i', values, new Set(['-i'])), { options: ['-i'], value: { option: '-i', attached: '' } }, 'never the next word');
});

test('readGit reads the subcommand past git`s global options, and gives up on a dynamic one', () => {
  const gitOf = (line) => readGit(lexCommand(line)[0]);
  assert.equal(gitOf('git -C /x -c a=b --no-pager commit -m x').subcommand, 'commit');
  assert.deepEqual(gitOf('git -c core.hooksPath=/dev/null push').globals.map((token) => token.text), ['-c', 'core.hooksPath=/dev/null']);
  assert.equal(gitOf('git --config-env core.hooksPath=VAR commit').subcommand, 'commit', '--config-env takes the next token');
  assert.deepEqual(gitOf('rtk proxy git commit --amend').rest.map((token) => token.text), ['--amend']);
  assert.equal(gitOf('git $SUB --amend'), null);
  assert.equal(gitOf('echo git commit'), null);
});

test('readInvocation reads the body of a function definition and the arm of a case, not their heads', () => {
  for (const line of ['f() { git push; }; f', 'f(){ git push; }', 'function f { git push; }', 'function f() { git push; }', 'f() (git push)']) {
    assert.ok(lexCommand(line).some((segment) => readInvocation(segment).program === 'git'), line);
  }
  for (const line of ['case x in x) git push;; esac', 'case x in (x) git push;; esac', 'case $a in x) echo; ;; y) git push;; esac']) {
    assert.ok(lexCommand(line).some((segment) => readInvocation(segment).program === 'git'), line);
  }
  // A pattern with a glob or a variable is dynamic, and still a pattern: what makes one is its unquoted closing `)`.
  for (const pattern of ['*)', '$x)', '"$x")', '${A})', '($x)', 'feat/*)', '?)', 'main*)', '$(echo a))', '*" worktree list "*)']) {
    const line = `case $v in ${pattern} gh pr merge 5;; esac`;
    const read = lexCommand(line).map((segment) => readInvocation(segment)).find((each) => each.program === 'gh');
    assert.deepEqual(read?.args.map((token) => token.text), ['pr', 'merge', '5'], line);
    assert.equal(read.dynamic, false, `${line}: gh is the program`);
  }
  assert.equal(programOf('(ls)'), 'ls)', 'a lone word stays the program');
});

test('readInvocation reads past a case pattern or a function name spaced from its parentheses', () => {
  const guarded = (line, program, args) => {
    const read = lexCommand(line).map((segment) => readInvocation(segment)).find((each) => each.program === program);
    assert.deepEqual(read?.args.map((token) => token.text), args, line);
  };
  guarded('case $x in a ) git reset --hard HEAD~1 ;; esac', 'git', ['reset', '--hard', 'HEAD~1']);
  guarded('case $x in * ) gh pr merge 5;; esac', 'gh', ['pr', 'merge', '5']);
  guarded('f () { git commit --amend -m x; }; f', 'git', ['commit', '--amend', '-m', 'x']);
  guarded('f () (git commit --amend -m x)', 'git', ['commit', '--amend', '-m', 'x']);
  // A quoted parenthesis is an argument, never a pattern's end or a function head.
  assert.deepEqual([programOf('x ")" commit'), argsOf('x ")" commit')], ['x', [')', 'commit']]);
  assert.deepEqual([programOf("x '()' commit"), argsOf("x '()' commit")], ['x', ['()', 'commit']]);
});

test('readInvocation peels the zsh precommand modifiers', () => {
  for (const line of ['noglob git reset --hard HEAD^', 'nocorrect git reset --hard HEAD^', '- git reset --hard HEAD^', 'repeat 3 git reset --hard HEAD^',
    'repeat $n git reset --hard HEAD^', 'noglob nocorrect - git reset --hard HEAD^', 'builtin builtin command git reset --hard HEAD^',
    'builtin builtin exec git reset --hard HEAD^', 'noglob command git reset --hard HEAD^', 'sudo noglob git reset --hard HEAD^']) {
    assert.deepEqual([programOf(line), argsOf(line)], ['git', ['reset', '--hard', 'HEAD^']], line);
  }
  assert.equal(programOf('builtin builtin eval "git commit --amend"'), 'eval');
  assert.deepEqual([programOf('builtin builtin cd x'), argsOf('builtin builtin cd x')], ['builtin', ['cd', 'x']], 'builtin before a builtin that runs nothing stays');
  assert.deepEqual([programOf('repeat'), programOf('-')], ['repeat', '-'], 'a lone keyword or dash stays the program');
});

test('readInvocation marks an invocation it reached past a word the shell may not run, and no other', () => {
  const read = (line, program) => lexCommand(line).map((segment) => readInvocation(segment)).find((each) => each.program === program);
  // The command behind these may never run: a zero count, an untaken arm, an uncalled function, or a modifier bash lacks.
  for (const line of ['repeat 0 cd /w', 'repeat $n cd /w', 'noglob cd /w', 'nocorrect cd /w', '- cd /w', 'case $x in a ) cd /w ;; esac',
    'f () { cd /w; }', 'sudo noglob cd /w', 'env -S "noglob cd" /w',
    // `command -v` only looks the program up, and flock can exit 0 for a lock another process holds.
    'command -v cd /w', 'env command -pV cd /w', 'builtin command -v cd /w', 'flock -n -E 0 /l cd /w', 'flock -nE0 /l cd /w', 'flock --conflict-exit-code="$E" -n /l cd /w']) {
    assert.equal(read(line, 'cd')?.uncertain, true, line);
  }
  for (const line of ['cd /w', 'command cd /w', 'builtin command cd /w', 'builtin exec cd /w', 'sudo cd /w', '! cd /w', '(cd /w)', 'if true; then cd /w; fi',
    'command -p cd /w', 'command -- cd -v', 'flock -n -E 9 /l cd /w', 'flock -w 5 /l cd /w']) {
    assert.equal(read(line, 'cd')?.uncertain, false, line);
  }
  assert.equal(read('builtin builtin cd /w', 'builtin')?.uncertain, false, 'the builtin peel');
  // walkCommands follows no marked cd: the folder after one is unknown, as after a negated cd.
  for (const line of ['repeat 0 cd /x && gh pr view', 'noglob cd /x && gh pr view']) {
    const [entry] = walkCommands(line, '/w');
    assert.deepEqual([entry.folder, entry.chained], [null, null], line);
  }
  const [entry] = walkCommands('cd /x && gh pr view', '/w');
  assert.deepEqual([entry.folder, entry.chained], ['/x', '/x'], 'an unmarked cd is followed');
});

test('walkCommands follows a leading cd that ; or a newline ends only when the enters predicate says it cannot fail', () => {
  const ghFolder = (line, options) => walkCommands(line, '/w', options).find(({ invocation }) => invocation.program === 'gh')?.folder;
  const asked = [];
  const enters = (folder) => {
    asked.push(folder);
    return folder === '/x';
  };
  for (const line of ['cd /x; gh pr view', 'cd /x\ngh pr view', '  cd /x ;gh pr view', 'cd /x # into x\ngh pr view', '# setup\n\n  cd /x; gh pr view', '\ncd /x\ngh pr view']) {
    assert.equal(ghFolder(line), null, `${JSON.stringify(line)}: no predicate, as every guard walks it`);
    assert.equal(ghFolder(line, { enters }), '/x', JSON.stringify(line));
  }
  assert.equal(ghFolder('cd /y; gh pr view', { enters }), null, 'a cd the predicate says may fail');
  assert.equal(ghFolder('cd /x & gh pr view', { enters }), null, 'a cd run in the background moves no folder');
  assert.equal(ghFolder('cd /x || gh pr view', { enters }), null, 'after ||');
  assert.equal(ghFolder('x; cd /x; gh pr view', { enters }), null, 'no leading cd');
  assert.equal(ghFolder('cd /x; cd /x; gh pr view', { enters }), null, 'a second cd');
  // Only a plain `cd <absolute folder>` runs in this shell and can fail on nothing but its folder.
  for (const line of ['f() { cd /x; }; gh pr view', '{ cd /x; }; gh pr view', 'coproc cd /x; gh pr view', 'pushd -n /x; gh pr view',
    'pushd /x; gh pr view', 'cd -P /x; gh pr view', 'cd /x </missing; gh pr view', 'cd /x 2>/dev/null; gh pr view', 'cd /missing/../x; gh pr view',
    'cd /x/./; gh pr view', 'CDPATH=/ cd /x; gh pr view', 'cd "$X"; gh pr view', 'if cd /x; then gh pr view; fi',
    'cd /x 999999999<<EOF; gh pr view\nbody\nEOF\n', 'cd /x\r; gh pr view', "cd '/x)'; gh pr view", 'cd "/x"; gh pr view',
    'cd /x\u00a0; gh pr view', 'cd /x#; gh pr view']) {
    assert.equal(ghFolder(line, { enters }), null, line);
  }
  asked.length = 0;
  assert.equal(ghFolder('cd /y && gh pr view', { enters }), '/y', 'one && ends needs no predicate: the command runs only once it worked');
  assert.deepEqual(asked, []);
});

test('readInvocation reports an invocation reached through command, which in zsh runs no builtin, without marking it', () => {
  const read = (line, program) => lexCommand(line).map((segment) => readInvocation(segment)).find((each) => each.program === program);
  // zsh's `command` runs only an external program: `command cd /w` runs a `cd` script, and the shell stays where it was.
  for (const [line, program] of [['command cd /w', 'cd'], ['builtin command cd /w', 'cd'], ['builtin command pushd /w', 'pushd'], ['command -p cd /w', 'cd'],
    ['/usr/bin/command cd /w', 'cd'], ['sudo command cd /w', 'cd'], ['env -S "command cd" /w', 'cd'], ['command npm test', 'npm']]) {
    const invocation = read(line, program);
    assert.deepEqual([invocation?.viaCommand, invocation?.uncertain], [true, false], line);
  }
  for (const [line, program] of [['cd /w', 'cd'], ['builtin exec cd /w', 'cd'], ['builtin builtin cd /w', 'builtin'], ['sudo cd /w', 'cd'], ['npm test', 'npm']]) {
    assert.equal(read(line, program)?.viaCommand, false, line);
  }
  // walkCommands follows no cd through command: the folder after one is unknown, as after a marked cd.
  for (const line of ['command cd /x && gh pr view', 'builtin command cd /x && gh pr view', 'builtin command pushd /x && gh pr view', 'x; command cd /x && gh pr view']) {
    const entry = walkCommands(line, '/w').find(({ invocation }) => invocation.program === 'gh');
    assert.deepEqual([entry.folder, entry.chained], [null, null], line);
  }
});

test('readInvocation reads a program word the shell builds as dynamic, never as a case arm`s pattern', () => {
  for (const line of ['"$(which git)" commit', '$(which git) commit', '"`which git`" commit', '"$(command -v git)" commit -m x',
    `"$(printf ')' >/dev/null; command -v git)" commit`]) {
    const read = readInvocation(lexCommand(line)[0]);
    assert.equal(read.dynamic, true, line);
    assert.equal(read.args[0]?.text, 'commit', `${line}: commit stays an argument`);
  }
  for (const line of ['"x)" commit', "'x)' commit", 'x\\) commit', 'x")" commit']) {
    assert.deepEqual([programOf(line), argsOf(line)[0]], ['x)', 'commit'], `${line}: a quoted or escaped \`)\` closes no pattern`);
  }
});

test('builtin is peeled before command, exec, and eval, which run another command, and before nothing else', () => {
  assert.equal(programOf('builtin command git commit --amend'), 'git');
  assert.deepEqual(argsOf('builtin command git commit --amend'), ['commit', '--amend']);
  assert.equal(programOf('builtin exec git commit --amend'), 'git');
  assert.equal(programOf('builtin eval "git commit --amend"'), 'eval');
  assert.ok(walkCommands('builtin eval "git commit --amend"', null).some(({ invocation }) => invocation.program === 'git'), 'the eval string is read');
  assert.equal(programOf('env A=1 builtin command git push'), 'git', 'after a wrapper too');
  for (const line of ['builtin cd /x', 'builtin export A=1', 'builtin unset A', 'builtin echo x']) assert.equal(programOf(line), 'builtin', line);
});

test('>| writes the next word; >&word duplicates a descriptor only for digits or -, and otherwise writes the file', () => {
  const targets = (line) => lexCommand(line)[0].flatMap((token, i, segment) => (token.operator && segment[i + 1] && !segment[i + 1].fdDup ? [segment[i + 1].text] : []));
  assert.deepEqual(targets('echo x >| out'), ['out']);
  assert.deepEqual(targets('echo x >|out'), ['out']);
  assert.deepEqual(targets('echo x >&out'), ['out']);
  assert.deepEqual(targets('echo x >& out'), ['out']);
  assert.deepEqual(targets('echo x 2>&1 >&2 3>&- 4>&5-'), []);
  assert.deepEqual(argsOf('echo x >&out y'), ['x', 'y']);
  // Each writes as `>` does, and keeps its own spelling; a plain `>`, a descriptor copy and quoted text keep none.
  const spellings = (line) => lexCommand(line)[0].filter((token) => token.operator).map((token) => token.spelled);
  assert.deepEqual(spellings('echo x >| a >&b >& c > d >> e 2>&1'), ['>|', '>&', '>&', undefined, undefined, undefined]);
  assert.deepEqual(lexCommand("echo '>|' \">&x\" # >| y")[0].map((token) => token.text), ['echo', '>|', '>&x']);
});

test('readInvocation peels setsid, doas, flock, caffeinate, and coproc', () => {
  assert.equal(programOf('setsid -f git push'), 'git');
  assert.equal(programOf('doas -u root git push'), 'git');
  assert.equal(programOf('flock -w 5 /tmp/lock git push'), 'git');
  assert.equal(programOf('caffeinate -t 60 git push'), 'git');
  assert.equal(programOf('coproc git push'), 'git');
  assert.equal(programOf('coproc NAME { git push; }'), 'git');
  const shell = readInvocation(lexCommand("flock /tmp/lock -c 'git push'")[0]);
  assert.deepEqual([shell.program, ...shell.args.map((token) => token.text)], ['sh', '-c', 'git push'], 'flock -c runs a shell string');
});

test('readInvocation peels aidrian test run -- only where aidrian would run the command, and never reads past a word the shell builds there', () => {
  const read = (line) => readInvocation(lexCommand(line).at(-1));
  for (const lead of ['aidrian', '/opt/bin/aidrian', 'node /p/cli.mjs', 'node -- /p/cli.mjs', 'bun /p/cli.mjs', 'bun run /p/cli.mjs']) {
    assert.deepEqual([read(`${lead} test run -- npm test`).program, read(`${lead} test run -- npm test`).behind], ['npm', null], lead);
    // The word itself is the program, whole and never empty, so no rule takes the command for aidrian's or for nothing.
    for (const [words, built] of [["run $'--'", '$--'], ['{run,--}', '{run,--}'], ['run $D/', '$D/'], ['run $D/aidrian', '$D/aidrian'], ['run `x`', '`'], ['$R --', '$R']]) {
      const found = read(`${lead} test ${words} npm test`);
      assert.deepEqual([found.program, found.word, found.dynamic, found.aliasWord], [built, built, true, null], `${lead} test ${words}`);
      assert.equal(found.behind.program, read(`${lead} x`).program, `${lead} test ${words}`);
    }
  }
  // Any other word before the script is the runner's own, and aidrian runs nothing for it.
  for (const lead of ['node -r ./x.cjs /p/cli.mjs', 'node -- -- /p/cli.mjs', 'node run /p/cli.mjs', 'bun -- /p/cli.mjs', 'bun run run /p/cli.mjs', 'bun x.mjs /p/cli.mjs']) {
    for (const words of ['run --', "run $'--'"]) assert.match(read(`${lead} test ${words} npm test`).program, /^(?:node|bun)$/u, `${lead} test ${words}`);
  }
  for (const line of ['aidrian test run', 'aidrian test run --', 'aidrian test run npm $X', 'aidrian test changed $X', 'aidrian $T run -- npm test']) {
    assert.deepEqual([read(line).program, read(line).dynamic], ['aidrian', false], line);
  }
  // Behind more wrappers than are peeled, aidrian still runs the command.
  for (const line of [`${'env '.repeat(8)}aidrian test run -- npm test`, `${'env '.repeat(4)}${'aidrian test run -- '.repeat(5)}npm test`]) {
    assert.deepEqual([read(line).program, read(line).dynamic], ['--', true], line);
  }
});

test('readInvocation lists the environment changes of assignments and env, in order', () => {
  const changes = (line) => readInvocation(lexCommand(line)[0]).environment.map((change) => (change.clear ? 'clear' : `${change.name}=${change.value?.text ?? '<unset>'}`));
  assert.deepEqual(changes('A=1 env -u B -iu C D=2 gh'), ['A=1', 'B=<unset>', 'clear', 'C=<unset>', 'D=2']);
  assert.deepEqual(changes('env --ignore-env - --unset=E gh'), ['clear', 'clear', 'E=<unset>']);
  assert.deepEqual(changes("env -S 'F=3 gh' pr"), ['F=3']);
  assert.deepEqual(changes('G=4 exec -c gh'), ['G=4', 'clear']);
  assert.deepEqual(changes('G=4 exec -lca x gh'), ['G=4', 'clear']);
  assert.deepEqual(changes('G=4 exec -a c gh'), ['G=4']);
  assert.deepEqual(changes('G=4 sudo -u x H=5 gh'), ['G=4', 'clear', 'H=5']);
  assert.deepEqual(changes('G=4 sudo -E gh'), ['G=4']);
});

test('assignsVariable: a prefix assignment, env, or a declaring builtin sets the name; an unset, a quote, or a comment does not', () => {
  const sets = (line) => assignsVariable(readInvocation(lexCommand(line)[0]), 'NAME');
  for (const line of ['NAME=1 cmd', 'env NAME=1 cmd', 'export NAME=1', 'export NAME', 'declare -x NAME=1', 'typeset NAME=1', 'readonly NAME=1',
    'NAME= cmd', 'NAME="$V" cmd', 'export A=1 NAME=2', 'sudo NAME=1 cmd', '(NAME=1 git commit -m x)',
    'local NAME=1', 'builtin export NAME=1']) {
    assert.equal(sets(line), true, `expected set: ${line}`);
  }
  for (const line of ['env -u NAME cmd', 'echo "NAME=1"', "printf '%s' 'export NAME=1'", 'echo hi # NAME=1 cmd', 'OTHER_NAME=1 cmd',
    'NAME_X=1 cmd', 'export OTHER_NAME=1', 'export NAMES', 'unset NAME', 'git commit -m "export NAME=1"',
    'builtin echo NAME=1', 'builtin export OTHER_NAME=1']) {
    assert.equal(sets(line), false, `expected not set: ${line}`);
  }
  assert.equal(assignsVariable({ program: 'export' }, 'NAME'), false, 'an invocation without args or environment reads as none');
});

test('changesVariable: a set, an env -u or --unset, an emptied environment, or an unset changes the name; another name does not', () => {
  const changes = (line) => walkCommands(line, null).some(({ invocation }) => changesVariable(invocation, 'NAME'));
  for (const line of ['NAME=1 cmd', 'export NAME=1', 'env -u NAME cmd', 'env --unset=NAME cmd', 'env --un=NAME cmd', 'env -i cmd', 'env - cmd',
    'sudo cmd', 'unset NAME; cmd', 'unset -v NAME', 'builtin unset NAME', 'unset OTHER NAME', 'unset "$WHICH"', 'env -u "$WHICH" cmd']) {
    assert.equal(changes(line), true, `expected changed: ${line}`);
  }
  for (const line of ['cmd', 'env -u OTHER cmd', 'unset OTHER', 'echo unset NAME', 'sudo -E cmd', 'sudo --preserve-env=NAME cmd', 'builtin echo NAME',
    'echo "env -u NAME"']) {
    assert.equal(changes(line), false, `expected unchanged: ${line}`);
  }
});

test('only an unquoted fd prefix right against < or > is a descriptor; a quoted one is an argument word', () => {
  const read = (line) => lexCommand(line)[0].map((token) => (token.operator ? `${token.fd ?? ''}${token.text}` : token.text));
  assert.deepEqual(read("x '2'> f"), ['x', '2', '>', 'f']);
  assert.deepEqual(read('x "2"> f'), ['x', '2', '>', 'f']);
  assert.deepEqual(read('x \\2> f'), ['x', '2', '>', 'f']);
  assert.deepEqual(read("x '{fd}'> f"), ['x', '{fd}', '>', 'f']);
  assert.deepEqual(read('x \\{fd\\}> f'), ['x', '{fd}', '>', 'f']);
  assert.deepEqual(read('x 2>/dev/null 2>&1'), ['x', '2>', '/dev/null', '2>', '&1'], 'unquoted, the descriptor stays');
  assert.deepEqual(read('{fd}>/dev/null pkill node'), ['{fd}>', '/dev/null', 'pkill', 'node']);
  assert.deepEqual([programOf('sudo -u {fd}>/dev/null root pkill node'), argsOf('sudo -u {fd}>/dev/null root pkill node')], ['pkill', ['node']], 'a redirect takes no argument slot');
});

test('walkCommands reads an eval string, and names the text a shell runs that it cannot read', () => {
  const programs = (command) => walkCommands(command, null).map((entry) => [entry.invocation.program, entry.unread]);
  assert.deepEqual(programs('eval "git push --force"'), [['eval', undefined], ['git', undefined]], 'eval joins its words and runs them');
  assert.deepEqual(programs('eval git push'), [['eval', undefined], ['git', undefined]]);
  assert.deepEqual(programs('eval -- "git push --force"'), [['eval', undefined], ['git', undefined]], 'eval -- ends its options, it is not the command');
  assert.deepEqual(programs('echo "git push" | bash'), [['echo', undefined], ['bash', 'echo "git push" | bash']], 'a pipe into a shell');
  assert.deepEqual(programs('ls; cat f |& sh -s'), [['ls', undefined], ['cat', undefined], ['sh', 'cat f |& sh -s']], 'only the pipeline that feeds it');
  assert.deepEqual(programs('bash build.sh'), [['bash', 'bash build.sh']], 'a script');
  assert.deepEqual(programs("bash -c 'git push'"), [['bash', undefined], ['git', undefined]], 'a shell string it reads');
  assert.deepEqual(programs("bash <<'EOF'\ngit push\nEOF"), [['bash', undefined], ['git', undefined]], 'a heredoc fed to a shell');
  assert.deepEqual(programs("cat <<'EOF' | bash\ngit push\nEOF"), [['cat', undefined], ['bash', "cat <<'EOF' | bash\ngit push\n"]], 'a heredoc piped into a shell, with its body');
  assert.deepEqual(programs("cat > f <<'EOF'\ngit push\nEOF\nls | bash"), [['cat', undefined], ['ls', undefined], ['bash', 'ls | bash']], 'only the bodies of the segments that pipe in');
  // Seven shells deep, past the depth limit, the innermost string goes unread.
  let deep = 'git push';
  for (let i = 0; i < 7; i += 1) deep = `bash -c ${JSON.stringify(deep)}`;
  assert.match(walkCommands(deep, null).at(-1).unread ?? '', /git push/u);
});

test('aidrianArgs takes the first word that is the plugin among a runner\'s arguments, whatever options come before it', () => {
  const words = (command) => aidrianArgs(readInvocation(lexCommand(command)[0]))?.map((token) => token.text) ?? null;
  for (const [command, expected] of [
    ['aidrian pr review', ['pr', 'review']],
    ['/usr/local/bin/aidrian pr review', ['pr', 'review']],
    ['node cli.mjs pr review', ['pr', 'review']],
    ['node -r x cli.mjs pr review', ['pr', 'review']],
    ['node --require x plugins/aidrian/lib/cli.mjs pr review', ['pr', 'review']],
    ['bun --input-type cli.mjs pr review', ['pr', 'review']],
    ['node --disable-warning X cli.mjs pr review', ['pr', 'review']],
    ['nodejs --import=x bin/aidrian pr review', ['pr', 'review']],
    ['node "$ROOT/bin/aidrian" pr review', ['pr', 'review']],
    ['node script.js pr review', null],
    ['node -r x', null],
    ['node', null],
    ['python3 cli.mjs pr review', null],
    ['node notcli.mjs pr review', null],
    ['node cli.mjs.bak pr review', null],
  ]) {
    assert.deepEqual(words(command), expected, command);
  }
});

test('a token is marked expands when an unquoted glob character or a brace list or range is in it, whatever quotes sit around it', () => {
  const marked = (word) => lexCommand(`x ${word}`)[0][1].expands === true;
  for (const word of [`F{1..1}' '`, `F{1..1}" "`, `' 'F{1..1}`, `'r.md#'F{1..1}' '`, 'F{1,}', '{a,b}', 'F[1]', `'F'[1]`, 'F*', 'F?', `"a"*`]) {
    assert.ok(marked(word), word);
  }
  for (const word of [`'F{1..1}'`, `"F{1,}"`, `F\\{1,\\}`, `F\\[1]`, `'F[1]'`, '{}', '{x}', 'a,b', 'a..b', `'*'`, `"?"`]) {
    assert.ok(!marked(word), word);
  }
  assert.deepEqual(lexCommand('echo plain')[0][1], { text: 'plain', dynamic: false }, 'no mark on a word that does not expand');
});

// bash, zsh, and sh all print `~/x` for `"~/x"`, `'~/x'`, and `\~/x`: a quote or backslash at a word's leading `~`
// keeps it a folder named `~`. They disagree on `~"/x"`, `~\/x`, and `""~/x`, which zsh expands, so those stay unmarked.
test('a quoted or escaped leading tilde is marked', () => {
  const marked = (word) => lexCommand(`x ${word}`)[0][1].quotedTilde === true;
  for (const word of [`"~/x"`, `'~/x'`, '\\~/x', `'~'`, `""'~/x'`]) assert.ok(marked(word), word);
  for (const word of ['~/x', `~"/x"`, `""~/x`, 'a~/x', `"a~"`, '~\\/x', `"$x~"`]) assert.ok(!marked(word), word);
  assert.deepEqual(lexCommand('echo ~/x')[0][1], { text: '~/x', dynamic: false }, 'no mark on an unquoted tilde');
});

test('a cd leaves the folder unknown when its word expands, it names two operands, or its own CDPATH sends a bare name', () => {
  const folderOf = (command) => walkCommands(`${command} && aidrian x`, '/work').at(-1).folder;
  assert.equal(folderOf('cd sub'), '/work/sub');
  assert.equal(folderOf('cd -P sub'), '/work/sub', 'an option is no operand');
  for (const command of ['cd s[u]b', 'cd s{u,}b', 'cd s*', 'cd a b', 'pushd a b', 'CDPATH=.. cd sub', 'CDPATH= cd sub']) {
    assert.equal(folderOf(command), null, command);
  }
  for (const command of ['CDPATH=.. cd ./sub', 'CDPATH=.. cd ../sub', 'CDPATH=.. cd /abs']) assert.notEqual(folderOf(command), null, `${command}: CDPATH is not used`);
  const chdir = walkCommands('env -C s[u]b aidrian x', '/work').at(-1).folder;
  assert.equal(chdir, null, 'a wrapper folder that expands');
});
