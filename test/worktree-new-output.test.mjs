// `aidrian worktree new` records the worktree in the session's links.jsonl only from the JSON the call printed
// (lib/session-links-writer.mjs, docs/hooks.md#session-ledger), so a call whose own output is piped, redirected
// elsewhere, or captured creates the worktree and records nothing, which no later run repairs. No instruction text an
// agent reads may show that losing form. Only the call's own operators are read, with the writer's own rule
// (keepsOutput) and the shared lexer: a pipe or a redirection of any other command on the line belongs to that command,
// and `aidrian worktree new <branch> && npm test | tee log` is a call the writer records.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { keepsOutput } from '../plugins/aidrian/lib/session-links-writer.mjs';
import { aidrianArgs, commandLines, lexPipeline, readInvocation } from '../plugins/aidrian/lib/shell-lex.mjs';

const ROOT = path.resolve(import.meta.dirname, '../plugins/aidrian');
// The instruction text a host loads: the skills both hosts read, and the agent sources the build writes agents from.
const TEXT = ['skills', 'agents-src', 'agent-addons'];

function markdownFiles(dir) {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

// The commands a Markdown text shows, as { command, line }: the body of each fenced block, whole, so a command a
// trailing `\` continues on the next line is read as it runs, and each inline code span of the prose on its own, so a
// pipe in a later span is no part of an earlier one. `<placeholder>` words become one word first, since a placeholder's
// `>` is no redirection. `line` is where the command's first line sits in the text, counted from 1.
function shownCommands(text) {
  const out = [];
  let opened = null;
  let body = [];
  const close = () => {
    out.push({ command: body.join('\n'), line: opened + 1 });
    opened = null;
  };
  for (const [index, line] of text.split('\n').entries()) {
    const fence = /^\s*(?:```|~~~)/u.test(line);
    if (fence && opened === null) {
      opened = index + 1;
      body = [];
    } else if (fence) close();
    else if (opened !== null) body.push(line);
    else for (const span of line.matchAll(/`([^`\n]+)`/gu)) out.push({ command: span[1], line: index + 1 });
  }
  if (opened !== null) close();
  return out.map(({ command, line }) => ({ command: command.replaceAll(/<[^<>\s]*>/gu, 'X'), line }));
}

const createsWorktree = (invocation) => {
  const [action, verb] = aidrianArgs(invocation) ?? [];
  return action?.text === 'worktree' && verb?.text === 'new';
};

// The `aidrian worktree new` calls of the text whose own output never reaches the ledger's hook, as { line, command }:
// the call is piped into the next command, one of its own redirections sends its output elsewhere (keepsOutput, the
// rule the writer itself reads), or it runs inside a command substitution, whose output the shell captures. The line a
// call is reported on is its own, inside a block of several.
function losingCalls(text) {
  const found = [];
  for (const { command, line } of shownCommands(text)) {
    if (!/worktree/u.test(command)) continue;
    // The command itself, then the body of every command substitution that would run in it: a captured call, at any depth.
    for (const [depth, run] of commandLines(command).entries()) {
      const { segments, separators, spans } = lexPipeline(run);
      segments.forEach((segment, index) => {
        if (!createsWorktree(readInvocation(segment))) return;
        const piped = separators[index] === '|' || separators[index] === '|&';
        if (depth === 0 && !piped && keepsOutput(segment)) return;
        const start = depth === 0 ? spans[index][0] : Math.max(command.indexOf(run), 0);
        found.push({ line: line + run.slice(0, start).split('\n').length - 1, command: run.slice(...spans[index]) });
      });
    }
  }
  return found;
}

test('the reader finds a call whose own output goes elsewhere, and leaves every other call alone', () => {
  const create = 'aidrian worktree new feat/x';
  // A call the writer records: a whole call, a planning call, a call in prose beside another command's pipe, a
  // redirection that keeps the output on stdout, and a pipe or redirection that belongs to a command after the call.
  assert.deepEqual(losingCalls('```bash\naidrian worktree new <branch> --plan [--base <ref>] [--fetch]\n```'), []);
  assert.deepEqual(losingCalls('Run `aidrian worktree new <branch>` first, then `npm test | tail -5`.'), []);
  assert.deepEqual(losingCalls(`\`${create} 2>/dev/null\``), [], 'a redirection that keeps the output on stdout is a call the writer reads');
  assert.deepEqual(losingCalls(`\`${create} && npm test | tee log\``), [], 'the pipe is npm test\'s, and the writer records the call');
  assert.deepEqual(losingCalls(`\`${create} && npm test > log\``), [], 'the redirection is npm test\'s');
  // A call whose own output is taken: by a pipe, by each redirection of its output, and by a substitution.
  assert.deepEqual(losingCalls(`\`${create} 2>&1 | tail -5\``), [{ line: 1, command: `${create} 2>&1` }]);
  assert.deepEqual(losingCalls(`\`${create} | tee out.json && npm test\``), [{ line: 1, command: create }]);
  for (const redirect of ['> out.json', '>out.json', '1>out.json', '>>out.json', '&>out.json', '&>>out.json', '>| out.json']) {
    assert.deepEqual(losingCalls(`\`${create} ${redirect}\``), [{ line: 1, command: `${create} ${redirect}` }], redirect);
  }
  assert.deepEqual(losingCalls(`\`folder=$(${create})\``), [{ line: 1, command: create }]);
  assert.deepEqual(losingCalls(`\`echo "$(cd x && ${create})"\``), [{ line: 1, command: create }], 'a call captured below the first substitution');
  // A line the shell continues: the pipe on the next line is the call's own.
  assert.deepEqual(losingCalls(`Before.\n\n\`\`\`bash\n${create} \\\n  | tee out.json\n\`\`\`\n`), [{ line: 4, command: `${create} \\` }]);
  assert.deepEqual(losingCalls(`\`\`\`bash\nnpm test | tail -5\n${create} > out.json\n\`\`\``), [{ line: 3, command: `${create} > out.json` }]);
});

test('no instruction text shows an aidrian worktree new whose own output goes elsewhere', () => {
  for (const dir of TEXT) {
    for (const file of markdownFiles(path.join(ROOT, dir))) {
      const hits = losingCalls(readFileSync(file, 'utf8'));
      assert.deepEqual(hits, [], `${path.relative(ROOT, file)} sends the command's output elsewhere: ${JSON.stringify(hits)}`);
    }
  }
});

// What the skill says about keeping the output is prose a reviewer judges for accuracy, so no case here pins a phrase
// of it (docs/test-practice.md). This holds the place: the Run section still opens with prose before its first step,
// where the rule sits, so dropping the warning altogether fails, and any rewrite of it passes.
test('the worktree-new skill opens its Run section with prose, before the first step', () => {
  const skill = readFileSync(path.join(ROOT, 'skills/worktree-new/SKILL.md'), 'utf8');
  const [, run = ''] = skill.split('\n## Run\n');
  const [preamble = ''] = run.split('\n1. ');
  assert.ok(preamble.trim().length > 0, 'the Run section opens with its first step, with no prose before it');
});
