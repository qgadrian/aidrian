// `aidrian worktree new` records the worktree in the session's links.jsonl only from the JSON the call printed
// (lib/session-links-writer.mjs, docs/hooks.md#session-ledger), so a call whose output is piped, redirected elsewhere,
// or captured creates the worktree and records nothing, which no later run repairs. The skill that runs the command
// must say so, and no instruction text an agent reads may show that losing form.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '../plugins/aidrian');
// The instruction text a host loads: the skills both hosts read, and the agent sources the build writes agents from.
const TEXT = ['skills', 'agents-src', 'agent-addons'];

function markdownFiles(dir) {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

// The commands of `text` that run `aidrian worktree new` and send its output elsewhere: each shell line of a fenced
// block and each inline code span is read as a command, its `<placeholder>` words removed first, since a placeholder's
// `>` is no redirection, and a command is reported when a pipe, an output redirection, or a capture takes its output.
function pipedCalls(text) {
  const found = [];
  let fenced = false;
  for (const [index, line] of text.split('\n').entries()) {
    if (/^\s*(?:```|~~~)/u.test(line)) {
      fenced = !fenced;
      continue;
    }
    const commands = fenced ? [line] : [...line.matchAll(/`([^`\n]+)`/gu)].map((match) => match[1]);
    for (const command of commands) {
      const bare = command.replaceAll(/<[^<>\s]*>/gu, 'X');
      if (!bare.includes('aidrian worktree new')) continue;
      if (/\|[^|]/u.test(bare) || /(?<![0-9&])>/u.test(bare) || bare.includes('$(')) found.push({ line: index + 1, command });
    }
  }
  return found;
}

test('the reader finds a piped, redirected, or captured call, and leaves a whole one alone', () => {
  assert.deepEqual(pipedCalls('```bash\naidrian worktree new <branch> --plan [--base <ref>] [--fetch]\n```'), []);
  assert.deepEqual(pipedCalls('Run `aidrian worktree new <branch>` first, then `npm test | tail -5`.'), []);
  assert.deepEqual(pipedCalls('`aidrian worktree new feat/x 2>&1 | tail -5`'), [{ line: 1, command: 'aidrian worktree new feat/x 2>&1 | tail -5' }]);
  assert.equal(pipedCalls('```bash\naidrian worktree new feat/x > out.json\n```').length, 1);
  assert.equal(pipedCalls('`folder=$(aidrian worktree new feat/x)`').length, 1);
  assert.deepEqual(pipedCalls('`aidrian worktree new feat/x 2>/dev/null`'), [], 'a redirection that keeps the output on stdout is a call the writer reads');
});

test('no instruction text shows an aidrian worktree new whose output goes elsewhere', () => {
  for (const dir of TEXT) {
    for (const file of markdownFiles(path.join(ROOT, dir))) {
      const hits = pipedCalls(readFileSync(file, 'utf8'));
      assert.deepEqual(hits, [], `${path.relative(ROOT, file)} sends the command's output elsewhere: ${JSON.stringify(hits)}`);
    }
  }
});

test('the worktree-new skill says the command output must be kept, and why', () => {
  const skill = readFileSync(path.join(ROOT, 'skills/worktree-new/SKILL.md'), 'utf8');
  const run = skill.split('## Run')[1].split('1. Plan first')[0].replace(/\s+/gu, ' ');
  assert.match(run, /never pipe it, redirect it elsewhere, or cut it short/u);
  assert.match(run, /printed JSON is the record/u);
  assert.match(run, /links the session to none/u);
});

test('the snapshot doc says a piped call left the session no worktree row', () => {
  const doc = readFileSync(path.resolve(import.meta.dirname, '../docs/handoff.md'), 'utf8');
  const section = doc.split('**The worktree.**')[1].split('**Plan progress.**')[0].replace(/\s+/gu, ' ');
  assert.match(section, /output was piped or redirected elsewhere wrote no row at all/u);
});
