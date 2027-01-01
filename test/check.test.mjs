import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { isNativeOnly, isScreenFile } from '../plugins/aidrian/lib/screen-check.mjs';
import { isIgnored } from '../plugins/aidrian/lib/git.mjs';
import { projectAgentWarnings } from '../plugins/aidrian/lib/agent-check.mjs';
import { projectAt, projectId } from '../plugins/aidrian/lib/project.mjs';
import { ATTENDED_CAVEAT, EXTERNAL_CAVEAT, PERMISSION_CAVEAT, PRECEDENCE_CAVEAT } from '../plugins/aidrian/lib/hosts/opencode-agent-files.mjs';
import { HOSTS } from '../plugins/aidrian/lib/hosts/index.mjs';
import { TARGET_FOLDER } from '../plugins/aidrian/lib/hosts/opencode-agent-files.mjs';
import { cliCall } from './cli-call.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXAMPLE = path.join(ROOT, 'examples/consumer');
const CLI = path.join(ROOT, 'plugins/aidrian/bin/aidrian');
const XDG = path.join(tmpdir(), 'aidrian-check-state');
const STATE = new RegExp(`^${XDG}/aidrian/projects/[a-z0-9-]+-[0-9a-f]{8}$`);
const REPOSITORY = JSON.parse(readFileSync(path.join(ROOT, 'plugins/aidrian/plugin.json'), 'utf8')).repository;

// A command in the test's process (test/cli-call.mjs), and one as a process: runProcess is kept where only a process shows
// the behaviour, docs/test-processes.md#commands-in-the-tests-process, and each one says why.
const run = (args, cwd) => cliCall(args, { cwd, env: { ...process.env, XDG_STATE_HOME: XDG } });
const runProcess = (args, cwd) => spawnSync(CLI, args, { cwd, encoding: 'utf8', env: { ...process.env, XDG_STATE_HOME: XDG } });
const ok = (stdout) => stdout.split('\n')[0];
// What aidrian check refused over, not what it warned or noted about: the errors print last, each with no prefix.
const errorLines = (stderr) => stderr.split('\n').filter((line) => line && !line.startsWith('warning: ') && !line.startsWith('note: '));
const stateLine = (stdout) => stdout.split('\n')[1].replace(/^state: /, '');
// The record commands' refusal, which the check prints as a warning.
const insideText = (top) => `the state folder is inside this repository's checkout ${top}, and the review record is read from it: in .aidrian/config.json, set "state": { "dir": null } for the default folder, or any folder outside every checkout of this repository, and commit that change alone in its own pull request, which gets no local review record, so the Human merges it. Once it lands, on each machine, from a clean checkout on the base branch, move the old folder's contents to the folder \`aidrian state\` prints.`;

// A git repository with the example consumer's project folder, docs, and .gitignore copied in.
function exampleRepo(t) {
  // realpath: git prints real paths, and on macOS the temp folder is behind a symlink.
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-check-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', dir]);
  for (const entry of ['.aidrian', 'docs', '.gitignore']) cpSync(path.join(EXAMPLE, entry), path.join(dir, entry), { recursive: true });
  return dir;
}

// A git repository with the example's .gitignore and one bucket of one untagged 40-byte doc.
function tempRepo(t) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-check-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', dir]);
  cpSync(path.join(EXAMPLE, '.gitignore'), path.join(dir, '.gitignore'));
  mkdirSync(path.join(dir, '.aidrian/knowledge'), { recursive: true });
  mkdirSync(path.join(dir, 'kb'));
  writeFileSync(path.join(dir, 'kb/ref.md'), '# Reference\n\nA long reference doc here.\n');
  writeFileSync(path.join(dir, '.aidrian/knowledge/kb.json'), JSON.stringify({ dir: 'kb', description: 'Ref.', docs: { 'ref.md': { summary: 'The reference.' } } }));
  return dir;
}

test('check passes on a copy of the example consumer in its own repository', async (t) => {
  const dir = exampleRepo(t);
  // As a process, so the check command stays tested through bin/aidrian's own entry, the exit code it sets, and what it writes.
  const { status, stdout, stderr } = runProcess(['check'], path.join(dir, 'docs'));
  assert.deepEqual([status, ok(stdout), stderr], [0, 'ok: .aidrian (2 buckets, 8 docs)', '']);
  assert.match(stateLine(stdout), STATE);
  // The two limits on what one session reads, a line each: the always-doc bytes, and the room left under
  // knowledge.summaryChars, which is no budget and so is no part of the budget line.
  assert.match(stdout.split('\n')[2], /^budget: \d+ of 16384 always-doc bytes \(engineering \d+, product 0\)$/);
  assert.match(stdout.split('\n')[3], /^summaries: longest \d+ of 160 characters \("docs\/knowledge\/\S+\.md", \d+ characters left\)$/);
  // The four things a session has before work: its knowledge above, then the specialists, skills, and model pins
  // this copy ships (lib/readiness.mjs).
  assert.match(stdout.split('\n')[4], /^readiness: specialists claude \d+, codex \d+, opencode \d+; skills \d+; model pins 0 of 0$/);
  assert.equal(stdout.split('\n').length, 6);
});

test('check fails, and session start warns, when the running plugin is older than the version config.json requires', async (t) => {
  const dir = exampleRepo(t);
  const file = path.join(dir, '.aidrian/config.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...config, requires: { aidrian: '999.0.0' } }));
  const { status, stderr } = await run(['check'], dir);
  assert.equal(status, 1);
  assert.match(stderr, /^this project requires aidrian 999\.0\.0 or later, and this session runs \d+\.\d+\.\d+ from \S+plugins\/aidrian: update the plugin, then start a new session$/mu);
  const hook = spawnSync(process.execPath, [path.join(ROOT, 'plugins/aidrian/scripts/hook-session-start.mjs')], { input: JSON.stringify({ cwd: dir }), encoding: 'utf8', env: { ...process.env, XDG_STATE_HOME: XDG } });
  assert.match(hook.stdout, /^Plugin too old: this project requires aidrian 999\.0\.0 or later/mu);
  writeFileSync(file, JSON.stringify({ ...config, requires: { aidrian: '0.1.0' } }));
  assert.equal((await run(['check'], dir)).status, 0, 'a floor at or below the running plugin passes');
  writeFileSync(file, JSON.stringify({ ...config, requires: { aidrian: 'latest' } }));
  assert.match((await run(['check'], dir)).stderr, /"requires\.aidrian" must be a plugin version such as "0\.17\.0", or null/u);
});

test('check warns past the knowledge budgets, and fails when the always docs pass twice theirs', async (t) => {
  const dir = exampleRepo(t);
  const bytes = (doc) => statSync(path.join(dir, 'docs/knowledge', doc)).size;
  const always = bytes('engineering/working-agreement.md');
  // branches-and-reviews.md is the largest tagged doc of the example, so it is the only one over this limit.
  const largest = bytes('engineering/branches-and-reviews.md');
  const check = async (budgets) => {
    writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, knowledge: { budgets } }));
    return run(['check'], dir);
  };
  const warned = await check({ alwaysBytes: always - 1, taggedDocBytes: largest - 1 });
  assert.equal(warned.status, 0);
  assert.match(warned.stdout, new RegExp(`\nbudget: ${always} of ${always - 1} always-doc bytes \\(engineering ${always}, product 0\\)\nsummaries: longest \\d+ of 160 characters \\([^\n]+\\)\nreadiness: [^\n]+\n$`));
  assert.deepEqual(warned.stderr.split('\n'), [
    `warning: always docs: ${always} bytes, over knowledge.budgets.alwaysBytes (${always - 1}); every session and subagent reads them: ` +
      'keep one or two short docs, and move the rest behind tags or to search',
    `warning: docs/knowledge/engineering/branches-and-reviews.md: ${largest} bytes, over knowledge.budgets.taggedDocBytes (${largest - 1}); ` +
      'every route to orchestration, review reads it whole: split it into a short rule card and a reference, or drop its tags so only search finds it',
    '',
  ]);
  const failed = await check({ alwaysBytes: Math.floor((always - 1) / 2) });
  assert.deepEqual([failed.status, failed.stdout], [1, '']);
  assert.match(failed.stderr, new RegExp(`^always docs: ${always} bytes, over twice knowledge\\.budgets\\.alwaysBytes \\(${Math.floor((always - 1) / 2)}\\); `));
});

test('knowledge.budgets.enforce "fail" makes an over-budget doc an error, and a pinned doc fails only once it grows', async (t) => {
  const dir = exampleRepo(t);
  const doc = 'docs/knowledge/engineering/branches-and-reviews.md';
  const largest = statSync(path.join(dir, doc)).size;
  const file = path.join(dir, '.aidrian/config.json');
  const check = async (budgets) => {
    writeFileSync(file, JSON.stringify({ version: 1, knowledge: { budgets: { taggedDocBytes: largest - 1, ...budgets } } }));
    return run(['check'], dir);
  };
  const over = `${doc}: ${largest} bytes, over knowledge.budgets.taggedDocBytes (${largest - 1})`;
  const escaped = over.replace(/[.()]/gu, '\\$&');
  assert.equal((await check({})).status, 0, 'the default, "warn", still passes');
  const failed = await check({ enforce: 'fail' });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, new RegExp(`^${escaped}; every route to orchestration, review reads it whole`, 'mu'));

  const pinned = await check({ enforce: 'fail', baseline: { [doc]: largest } });
  assert.deepEqual([pinned.status, pinned.stderr.split('\n')[0]], [0, `warning: ${over}, pinned in knowledge.budgets.baseline: every route to orchestration, review reads it whole: split it into a short rule card and a reference, or drop its tags so only search finds it`]);
  const grown = await check({ enforce: 'fail', baseline: { [doc]: largest - 1 } });
  assert.equal(grown.status, 1, 'a doc past its pin fails');
  assert.match(grown.stderr, new RegExp(`^${escaped}, and past its pin in knowledge\\.budgets\\.baseline \\(${largest - 1}\\); a pinned doc may only shrink`, 'mu'));
  // The bytes between a pin and a smaller doc are room to grow back to the pin, so under "fail" a slack pin is an error.
  const slack = await check({ enforce: 'fail', baseline: { [doc]: largest + 10, 'docs/gone.md': 5 } });
  assert.equal(slack.status, 1, 'a pin above its doc, and one on a doc that is gone, both fail');
  assert.deepEqual(errorLines(slack.stderr), [
    `${over}, pinned at ${largest + 10} in knowledge.budgets.baseline: lower the pin to ${largest}, since the bytes below a pin are room to grow back; run aidrian lint budget --pin`,
    'knowledge.budgets.baseline pins docs/gone.md, which is not an indexed doc: drop the pin; run aidrian lint budget --pin',
  ]);
  const loose = await check({ baseline: { [doc]: largest + 10, 'docs/gone.md': 5 } });
  assert.deepEqual([loose.status, errorLines(loose.stderr)], [0, []], 'under the default "warn" the same two pins only warn');
  assert.deepEqual(loose.stderr.split('\n').slice(0, 2), [
    `warning: ${over}, pinned at ${largest + 10} in knowledge.budgets.baseline: lower the pin to ${largest}, since the bytes below a pin are room to grow back; run aidrian lint budget --pin`,
    'warning: knowledge.budgets.baseline pins docs/gone.md, which is not an indexed doc: drop the pin; run aidrian lint budget --pin',
  ]);

  writeFileSync(path.join(dir, 'docs/knowledge/engineering/branches-and-reviews.md'), 'small\n');
  const always = statSync(path.join(dir, 'docs/knowledge/engineering/working-agreement.md')).size;
  writeFileSync(file, JSON.stringify({ version: 1, knowledge: { budgets: { enforce: 'fail', alwaysBytes: always - 1 } } }));
  assert.match((await run(['check'], dir)).stderr, new RegExp(`^always docs: ${always} bytes, over knowledge\\.budgets\\.alwaysBytes \\(${always - 1}\\)`, 'mu'), 'under "fail" the always total over its budget is an error too');
  assert.match((await check({ enforce: 'nope' })).stderr, /"knowledge\.budgets\.enforce" must be "warn" or "fail"/u);
  assert.match((await check({ baseline: { [doc]: 0 } })).stderr, /"knowledge\.budgets\.baseline" must be an object of doc paths, each to a whole number of bytes above 0/u);
});

test('knowledge.budgets.untaggedDocBytes caps the docs only search finds', async (t) => {
  const dir = tempRepo(t);
  const check = async (budgets) => {
    writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, knowledge: { budgets } }));
    return run(['check'], dir);
  };
  const note = 'note: 1 of 1 docs have no tags; no agent routes to them\n';
  assert.deepEqual([(await check({})).status, (await check({})).stderr], [0, note], 'no cap by default');
  const capped = await check({ untaggedDocBytes: 10, enforce: 'fail' });
  assert.deepEqual([capped.status, capped.stderr], [1, `${note}kb/ref.md: 40 bytes, over knowledge.budgets.untaggedDocBytes (10); agents read it whole once search finds it: split it by topic\n`]);
});

test('check passes on a config without tracker, and names the key of each tracker problem', async (t) => {
  const dir = exampleRepo(t);
  const check = async (config) => {
    writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, ...config }));
    return run(['check'], dir);
  };
  assert.deepEqual([(await check({})).status, (await check({})).stderr], [0, '']);
  const save = ['mcp__tracker__save_*'];
  const read = ['mcp__tracker__get_workspace'];
  const workspace = { expect: 'https://tracker.example/acme', field: 'url' };
  assert.equal((await check({ tracker: { enabled: true, workspace, readTools: read, writeTools: save } })).status, 0);
  const cases = [
    [{ enabled: 'yes' }, '"tracker.enabled" must be true or false'],
    [{ writeTools: ['mcp__*__save'] }, '"tracker.writeTools" has "mcp__*__save": a "*" can only end a pattern, as in mcp__github__*'],
    [{ workspace }, '"tracker.workspace" needs "tracker.readTools", the tools that read the connected workspace'],
    [{ readTools: read }, '"tracker.readTools" needs "tracker.workspace", the value those tools must report'],
    [{ enabled: true }, '"tracker.enabled" needs "tracker.writeTools", the tools the guard watches'],
    [{ enabled: true, writeTools: save }, '"tracker.enabled" needs one of "tracker.workspace", "tracker.team", or "tracker.project", the values a write is held to'],
    [{ enabled: true, writeTools: save, team: 'Notes' }, '"tracker.team" must be an object, or null'],
    [{ writeTools: ['Bash(git push)'] }, '"tracker.writeTools" has "Bash(git push)": a tracker tool is an MCP tool, so its pattern starts with "mcp__"'],
    [{ readTools: null }, '"tracker.readTools" must be a list of tool names'],
    [{ workspace: [] }, '"tracker.workspace" must be an object, or null'],
    [{ workspace, readTools: ['mcp__tracker__get_*'] }, '"tracker.readTools" has "mcp__tracker__get_*": a read tool is an exact tool name, with no "*"'],
    [{ workspace, readTools: read, writeTools: ['mcp__*'] }, '"tracker.readTools" has "mcp__tracker__get_workspace": a read tool cannot also match "tracker.writeTools", and "mcp__*" covers it'],
    [{ team: { key: 'NOTES-1', values: ['Notes'], createFields: ['team'], keyFields: ['id'] } }, '"tracker.team.key" must be a non-empty string with no hyphen or whitespace, such as NOTES'],
  ];
  for (const [tracker, problem] of cases) {
    const { status, stdout, stderr } = await check({ tracker });
    assert.deepEqual([status, stdout, stderr], [1, '', `.aidrian/config.json: ${problem}\n`], JSON.stringify(tracker));
  }
  const guarded = await check({ github: { autoMerge: { includeGuardedPaths: 'yes' } } });
  assert.equal(guarded.status, 1);
  assert.match(guarded.stderr, /"github\.autoMerge\.includeGuardedPaths" must be true or false/u);
  // github.autoMerge.includePolicyFiles on is valid, and warns while it is on, naming whether includeGuardedPaths is too.
  const risk = /^warning: github\.autoMerge\.includePolicyFiles is on, once both the default branch and the base commit it: a session may change and auto-merge a policy file such as config\.json, the policy that reviews and merges its pull requests, and the next pull request runs under that change$/mu;
  const policy = await check({ github: { autoMerge: { includeGuardedPaths: true, includePolicyFiles: true } } });
  assert.equal(policy.status, 0);
  assert.match(policy.stderr, risk);
  const alone = await check({ github: { autoMerge: { includePolicyFiles: true } } });
  assert.match(alone.stderr, /includePolicyFiles is on, but it counts for nothing while github\.autoMerge\.includeGuardedPaths is off:/u);
  assert.doesNotMatch((await check({ github: { autoMerge: { includeGuardedPaths: true } } })).stderr, /includePolicyFiles/u, 'off, no warning');
});

test('check says what the two check lists permit while github.conditionalChecks is empty, as a warning once the team allows auto-merge', async (t) => {
  const dir = exampleRepo(t);
  const check = async (github) => {
    writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, ...(github && { github }) }));
    return run(['check'], dir);
  };
  const skip = (prefix, entries) => new RegExp(`^${prefix}: github\\.conditionalChecks is empty while github\\.requiredChecks has ${entries}, so any check those entries do not name may report SKIPPED or NEUTRAL and a head with it still reads ready; name the checks a path filter may turn off in github\\.conditionalChecks, and every other skip is an unexpected skip that fails$`, 'mu');
  // With auto-merge allowed nothing reads the skipped names before the merge, so the line is something to fix.
  const merging = await check({ requiredChecks: ['Check', 'Tests'], autoMerge: { allow: true } });
  assert.deepEqual([merging.status, skip('warning', '2 entries').test(merging.stderr)], [0, true], merging.stderr);
  const line = merging.stderr.split('\n').find((each) => each.includes('conditionalChecks'));
  assert.doesNotMatch(line, /cover|complete|sufficient/u, 'it says what the lists permit, never that the entries cover what runs');
  // With auto-merge off a person reads the skipped names `aidrian pr checks` prints, so the same fact is information.
  assert.match((await check({ requiredChecks: ['Check'] })).stderr, skip('note', '1 entry'));
  assert.match((await check({ requiredChecks: ['Check'], autoMerge: { allow: false } })).stderr, skip('note', '1 entry'));
  assert.doesNotMatch((await check({ requiredChecks: ['Check'], conditionalChecks: ['docs'], autoMerge: { allow: true } })).stderr, /conditionalChecks/u, 'one entry closes the skip');
  // A project that configures no requiredChecks at all is the empty-list case the project run's auto-merge check
  // already refuses by itself, so this says nothing about it, and nor does an empty list written out.
  for (const github of [null, { autoMerge: { allow: true } }, { requiredChecks: [], autoMerge: { allow: true } }]) {
    const quiet = await check(github);
    assert.deepEqual([quiet.status, quiet.stderr], [0, ''], JSON.stringify(github));
  }
});

test('an entry of a check list that names no check is refused where it is written, not where the verdict holds a head', async (t) => {
  const dir = exampleRepo(t);
  const check = async (value) => {
    writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, ...value }));
    return run(['check'], dir);
  };
  // `=` alone names the empty name (check-names.mjs), so it matches no row the forge reports: before this type the
  // entry passed the schema and the verdict then held the head on a required check that printed as nothing, with
  // neither the line nor `--json` naming anything to look for. An empty entry was already refused here, and would be
  // the mirror of it: `name.includes('')` once made every row required, and the whole-name reading makes it none.
  const phrase = 'must be a list of check names, each a non-empty part of a check\'s name or, with a leading "=", a whole name, so neither "" nor "=" alone names a check';
  for (const key of ['requiredChecks', 'conditionalChecks', 'ignoreCancelledChecks']) {
    const refused = await check({ github: { [key]: ['=🎭 E2E', '='] } });
    assert.deepEqual([refused.status, refused.stdout], [1, ''], key);
    assert.equal(refused.stderr, `.aidrian/config.json: "github.${key}" ${phrase}\n`, key);
    // A whole name of whitespace alone is the same nameless entry with a space after the `=`, and the message says the
    // non-empty rule it has always enforced, so `[""]` is not answered with a sentence about `=` and nothing else.
    for (const bad of [[''], ['  '], ['\t'], ['= '], ['=  '], ['=\t']]) {
      assert.match((await check({ github: { [key]: bad } })).stderr, new RegExp(`"github\\.${key}" ${phrase.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}`, 'u'), `${key} ${JSON.stringify(bad)}`);
    }
    const taken = await check({ github: { [key]: ['=🎭 E2E', 'Tests (Node 22,'] } });
    assert.equal(taken.status, 0, `${key} takes a whole name beside a part of one: ${taken.stderr}`);
  }
  // A flow's own `checks` reach the same matcher through the evidence step, so they are held to the same rule.
  const flow = (checks) => ({ review: { flows: { booking: { files: ['src/**'], checks, invariants: [{ id: 'one', text: 'it holds' }] } } } });
  // It asks the shared predicate, so a blank entry and a blank whole name are refused here as well: the local list
  // check in review/config.mjs refuses an empty entry but not one of whitespace, which would match every row as a part.
  for (const entry of ['=', '= ', '  ', '\t']) {
    const flowed = await check(flow([entry]));
    assert.equal(flowed.status, 1, `flow check ${JSON.stringify(entry)}`);
    assert.match(flowed.stderr,
      new RegExp(`"review\\.flows\\.booking\\.checks" has ${JSON.stringify(entry).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}, which names no check: write a part of a check's name, or a whole name after a leading "="`, 'u'),
      flowed.stderr);
  }
  assert.equal((await check(flow(['=🎭 E2E']))).status, 0, 'a whole name is a flow check like any other');
});

test('check flags each write tool no read can clear, and only while the read rule applies', async (t) => {
  const dir = exampleRepo(t);
  const check = async (tracker) => {
    writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, tracker }));
    return run(['check'], dir);
  };
  const workspace = { expect: 'https://tracker.example/acme', field: 'url' };
  const team = { key: 'NOTES', values: ['Notes'], createFields: ['team'], keyFields: ['id'] };
  const readTools = ['mcp__a__read'];
  const noRead = (pattern) => `.aidrian/config.json: "tracker.writeTools" has "${pattern}": no tool in "tracker.readTools" is on its server, so no read can clear it\n`;
  const noServer = (pattern) => `.aidrian/config.json: "tracker.writeTools" has "${pattern}": it names no server, as in mcp__<server>__<tool>, so no read can clear it\n`;

  for (const pattern of ['mcp__b__save', 'mcp__b__save_*', 'mcp__b__*', 'mcp__a_b__save', 'mcp__a_b__*']) {
    const { status, stdout, stderr } = await check({ enabled: true, workspace, readTools, writeTools: [pattern] });
    assert.deepEqual([status, stdout, stderr], [1, '', noRead(pattern)], pattern);
  }
  for (const pattern of ['mcp__solo', 'mcp__solo_save', 'mcp__solo_']) {
    const { status, stdout, stderr } = await check({ enabled: true, workspace, readTools, writeTools: [pattern] });
    assert.deepEqual([status, stdout, stderr], [1, '', noServer(pattern)], pattern);
  }
  const several = await check({ workspace, readTools, writeTools: ['mcp__a__save_*', 'mcp__b__save_*', 'mcp__solo', 'mcp__c__*'] });
  assert.deepEqual([several.status, several.stderr], [1, `${noRead('mcp__b__save_*')}${noServer('mcp__solo')}${noRead('mcp__c__*')}`], 'each entry that cannot pass, with enabled off too');

  const passing = [
    ['a write on a read tool\'s server', ['mcp__a__save', 'mcp__a__save_*']],
    ['a * before the server name ends', ['mcp__b*', 'mcp__b_*']],
  ];
  for (const [label, writeTools] of passing) {
    const { status, stderr } = await check({ enabled: true, workspace, readTools, writeTools });
    assert.deepEqual([status, stderr], [0, ''], label);
  }
  const noWorkspace = await check({ enabled: true, team, writeTools: ['mcp__solo', 'mcp__b__save_*'] });
  assert.deepEqual([noWorkspace.status, noWorkspace.stderr], [0, ''], 'with no workspace there is no read rule');
  const badRead = await check({ workspace, readTools: [...readTools, 'mcp__a__get_*'], writeTools: ['mcp__b__save'] });
  assert.deepEqual([badRead.status, badRead.stderr], [1, '.aidrian/config.json: "tracker.readTools" has "mcp__a__get_*": a read tool is an exact tool name, with no "*"\n'], 'a bad read tool unsets the read rule, so it raises no second error');
});

test('check passes a tracker that lists both spellings of a server for reads and writes', async (t) => {
  const dir = exampleRepo(t);
  const tracker = {
    enabled: true,
    workspace: { expect: 'https://linear.app/acme', field: 'url' },
    readTools: ['mcp__plugin_linear_linear__get_workspace', 'mcp__linear__get_workspace'],
    writeTools: ['mcp__plugin_linear_linear__save_*', 'mcp__plugin_linear_linear__create_*', 'mcp__plugin_linear_linear__delete_*', 'mcp__linear__save_*', 'mcp__linear__create_*', 'mcp__linear__delete_*'],
    team: { key: 'NOTES', values: ['Notes'], createFields: ['team'], keyFields: ['id', 'issueId'] },
    project: { values: ['Notes launch'], field: 'project' },
  };
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, tracker }));
  const { status, stderr } = await run(['check'], dir);
  // It passes, with the one warning this key earns by setting a project rule: the tool names map it to Linear, whose
  // project field carries no name on a connection that takes a UUID alone, so that rule can never fire there. Nothing
  // about the two spellings it lists, which is what this case is about.
  assert.equal(status, 0);
  assert.match(stderr, /^warning: tracker\.enabled: on Linear, a write through the project field of a connection that names a project by UUID alone passes unchecked: /u);
  assert.equal(stderr.trim().split('\n').length, 1, stderr);
  assert.doesNotMatch(stderr, /writeTools|readTools|spell/u, 'and no complaint about either spelling');
});

// The project's own OpenCode config sets OpenCode up for it, whichever host's shell runs the check
// (lib/hosts/opencode-setup.mjs), so the check warns of the tracker writes no hook reaches there.
test('check warns of OpenCode\'s unguarded tracker route once the project\'s OpenCode config names this plugin', async (t) => {
  const dir = exampleRepo(t);
  const tracker = { enabled: true, provider: 'linear', workspace: { expect: 'https://linear.app/acme' }, team: { key: 'NOTES', values: ['Notes'] } };
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, tracker }));
  assert.deepEqual(await run(['check'], dir).then(({ status, stderr }) => [status, stderr]), [0, ''], 'no OpenCode config');
  writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({ plugins: ['github:acme/aidrian#main::path:plugins/aidrian'] }));
  const { status, stderr } = await run(['check'], dir);
  assert.equal(status, 0, stderr);
  assert.match(stderr, /^warning: tracker\.enabled: on OpenCode, a write through any MCP tool without active session guards passes unchecked: the sessionGuards plugin option defaults to false$/mu);
  assert.match(stderr, /^warning: tracker\.enabled: coverage of all tracker writes on OpenCode is unverified, so writes may pass unchecked: the bridge records tracker reads by default; checking tracker writes requires sessionGuards: true and successful guard setup$/mu);
});

// The gap a session would otherwise find mid-task: a project's own agents work on the host whose folder they live in,
// and are invisible on one that reads another folder. The check names it only where that host's own setup probe
// answers for this project, and the exit code never changes for it.
test('check names the project agents a host it is set up for cannot dispatch', async (t) => {
  const dir = exampleRepo(t);
  const agent = (id, head = '') => {
    mkdirSync(path.join(dir, '.claude/agents'), { recursive: true });
    writeFileSync(path.join(dir, `.claude/agents/${id}.md`), `---\nname: ${id}\ndescription: Reviews a change.\n${head}---\n\nReview it.\n`);
  };
  agent('local-reviewer');
  agent('local-editor', 'permissionMode: acceptEdits\n');
  const unset = await run(['check'], dir);
  assert.deepEqual([unset.status, unset.stderr], [0, ''], 'no host setup probe answers');

  writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({ plugins: ['github:acme/aidrian#main::path:plugins/aidrian'] }));
  const warned = await run(['check'], dir);
  assert.equal(warned.status, 0, warned.stderr);
  const line = warned.stderr.split('\n').find((each) => each.includes('aidrian agents sync'));
  assert.match(line ?? '', /^warning: OpenCode is set up here, and 1 of its own agents is registered for no host but the one whose folder it lives in, and 1 is refused by the translation\./u);
  assert.match(line ?? '', / Not registered: local-reviewer\./u);
  assert.match(line ?? '', / Refused: local-editor \(permissionMode "acceptEdits" has no OpenCode equivalent\)\./u);
  assert.ok((line ?? '').includes(` ${PERMISSION_CAVEAT} ${EXTERNAL_CAVEAT} ${PRECEDENCE_CAVEAT} ${ATTENDED_CAVEAT}`), line);
  assert.match(line ?? '', new RegExp(` Run aidrian agents sync --opencode in ${dir}, the checkout these definitions live in, to bring them in line$`, 'u'));

  const synced = await run(['agents', 'sync', '--opencode'], dir);
  assert.equal(synced.status, 1, synced.stderr);
  const after = await run(['check'], dir);
  assert.equal(after.status, 0, after.stderr);
  const left = after.stderr.split('\n').find((each) => each.includes('aidrian agents sync'));
  assert.match(left ?? '', /^warning: OpenCode is set up here, and 1 is refused by the translation\. Refused: local-editor \(/u);
  assert.doesNotMatch(left ?? '', /Not registered/u);

  rmSync(path.join(dir, '.claude/agents/local-editor.md'));
  const clean = await run(['check'], dir);
  assert.deepEqual([clean.status, clean.stderr.split('\n').filter((each) => each.includes('aidrian agents sync'))], [0, []]);

  // A source granting an MCP tool is carried like any other: the check reports no gap for a role that is registered,
  // whether or not the project declares the server, since the server is the project's own to configure.
  agent('local-tracker', 'tools: Read, mcp__supabase__execute_sql\n');
  assert.equal((await run(['agents', 'sync', '--opencode'], dir)).status, 0);
  const carried = await run(['check'], dir);
  assert.deepEqual([carried.status, carried.stderr.split('\n').filter((each) => each.includes('aidrian agents sync'))], [0, []]);
  assert.doesNotMatch(carried.stderr, /MCP server not configured/u);
});

// `aidrian check` inventories the project it was pointed at; `aidrian agents` reads the whole checkout from its top
// level. Where the project sits below that top level, the command would register another set of roles and leave these
// untouched, so the warning says what makes it unusable here instead of offering it.
test('check does not offer the sync command where it would act on another set of roles', async (t) => {
  const repo = exampleRepo(t);
  const nested = path.join(repo, 'packages', 'notes');
  mkdirSync(path.join(nested, '.claude/agents'), { recursive: true });
  for (const entry of ['.aidrian', 'docs']) cpSync(path.join(repo, entry), path.join(nested, entry), { recursive: true });
  writeFileSync(path.join(nested, '.claude/agents/local-reviewer.md'), '---\nname: local-reviewer\ndescription: Reviews a change.\n---\n\nReview it.\n');
  writeFileSync(path.join(nested, 'opencode.json'), JSON.stringify({ plugins: ['github:acme/aidrian#main::path:plugins/aidrian'] }));
  const result = await run(['check', '--project', nested], nested);
  assert.equal(result.status, 0, result.stderr);
  const line = result.stderr.split('\n').find((each) => each.includes('Not registered:'));
  assert.match(line ?? '', / Not registered: local-reviewer\./u);
  assert.match(line ?? '', /This project is not the top of its checkout \(.*\), which is the only folder aidrian agents reads, so that command would register another set of roles and not these/u);
  assert.doesNotMatch(line ?? '', /Run aidrian agents sync/u);
  // At the top of its own checkout the same project gets the command, and the command names that checkout. A check
  // pointed at another checkout is answered from the shell that ran it, and `aidrian agents` resolves git from the
  // folder it runs in: a bare command there would register the roles of the caller's own checkout and not these.
  const own = exampleRepo(t);
  mkdirSync(path.join(own, '.claude/agents'), { recursive: true });
  writeFileSync(path.join(own, '.claude/agents/local-reviewer.md'), '---\nname: local-reviewer\ndescription: Reviews a change.\n---\n\nReview it.\n');
  writeFileSync(path.join(own, 'opencode.json'), JSON.stringify({ plugins: ['github:acme/aidrian#main::path:plugins/aidrian'] }));
  const elsewhere = await run(['check', '--project', own], repo);
  const offered = elsewhere.stderr.split('\n').find((each) => each.includes('Not registered:')) ?? '';
  assert.match(offered, new RegExp(` Run aidrian agents sync --opencode in ${own}, the checkout these definitions live in, to bring them in line$`, 'u'));
  assert.doesNotMatch(offered, /Run aidrian agents sync --opencode to bring/u, 'no bare command the caller`s own checkout would answer');
  const top = await run(['check'], own);
  assert.match(top.stderr.split('\n').find((each) => each.includes('Not registered:')) ?? '', new RegExp(` in ${own}, the checkout these definitions live in,`, 'u'));
});

// Where git could not establish a checkout at all, no command is offered: `aidrian agents` refuses to run outside one,
// and which checkout it would read is precisely what the failed read did not say, so a command printed there is a
// command for whatever checkout the shell that runs it stands in.
test('check offers no sync command where git could not establish the checkout', () => {
  const host = { name: 'OpenCode', projectFolders: { agents: TARGET_FOLDER }, capabilities: { setUp: () => true } };
  const outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-check-outside-')));
  const read = () => ({ stop: null, removals: [], roles: [{ id: 'local-reviewer', state: 'unregistered', warnings: [] }] });
  const [line] = projectAgentWarnings({ env: {}, hosts: [host], root: outside, read });
  assert.match(line, / The checkout these definitions live in could not be read, so no sync command is offered for them: register them by hand, or run aidrian check again where git can read it$/u);
  assert.doesNotMatch(line, /Run aidrian agents sync/u);
  rmSync(outside, { force: true, recursive: true });
});

// The inventory's refusals leave through the same escape as its gap lines: a `stop` carries a repository-controlled
// path, and the check prints what this returns verbatim. A link in a folder the host reads is the discovery refusal
// that names a file, so a path with a newline in it reaches this line as the project wrote it.
test('a discovery refusal with a newline in its path is reported as one escaped line', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-check-stop-')));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  mkdirSync(path.join(dir, '.opencode/agents'), { recursive: true });
  writeFileSync(path.join(dir, 'elsewhere.md'), '---\ndescription: "Theirs."\nmode: subagent\n---\n\nTheirs.\n');
  symlinkSync(path.join(dir, 'elsewhere.md'), path.join(dir, '.opencode/agents/we\nird\u001b[31m.md'));
  const host = { name: 'OpenCode', projectFolders: { agents: TARGET_FOLDER }, capabilities: { setUp: () => true } };
  const lines = projectAgentWarnings({ env: {}, hosts: [host], root: dir });
  assert.equal(lines.length, 1, JSON.stringify(lines));
  assert.equal(lines[0].includes('\n'), false, JSON.stringify(lines[0]));
  assert.match(lines[0], /no agent of this project can be registered for it: \.opencode\/agents\/we\\u000aird\\u001b\[31m\.md: a link, where an unlinked regular file is expected/u);
});

// The inventory's own fallback line leaves through the same escape as every other line this check returns. No project
// reaches it -- every read on that path returns a `problem` instead of throwing -- so the inventory is replaced here to
// hold the claim the file's comment makes, rather than leaving the next throw added there to discover it.
test('a thrown inventory read is reported as one escaped line', () => {
  const host = { name: 'OpenCode', projectFolders: { agents: TARGET_FOLDER }, capabilities: { setUp: () => true } };
  const read = () => {
    throw new Error('broke at /tmp/we\nird/.claude/agents\u001b[31m');
  };
  const [line, ...rest] = projectAgentWarnings({ env: {}, hosts: [host], root: '/tmp/project', read });
  assert.deepEqual(rest, []);
  assert.equal(line.includes('\n'), false, JSON.stringify(line));
  assert.match(line, /^OpenCode is set up here, and the agents this project keeps could not be read: broke at \/tmp\/we\\u000aird\/\.claude\/agents\\u001b\[31m$/u);
});

// The inventory's `stop` leaves through the same escape as every other line this check returns, which is what the
// file's own comment claims of the whole boundary. It is the one line built from a path a project controls -- a POSIX
// file name may hold a newline outright -- so returned raw it ended the warning and wrote a line of its own, under the
// check's own `warning:` prefix, saying whatever that project named its file. The stop here is a real project's: a
// definition in a folder the host reads that cannot be read, so which role it defines is unknown.
//
// This runs the whole command, where `a discovery refusal with a newline in its path is reported as one escaped line`
// above asserts `projectAgentWarnings` alone. Neither covers the other: a function returning an escaped line says
// nothing about the printer that prefixes and writes it, and the CLI case that does read the printer carries a stop
// with no control character in it. What is held here is the composition -- that the escape survives the `warning:`
// prefix and reaches stderr with no raw control character and no second line forged beside the warning.
test('the inventory`s stop is escaped like every other line the check returns', async (t) => {
  const dir = exampleRepo(t);
  mkdirSync(path.join(dir, '.claude/agents'), { recursive: true });
  writeFileSync(path.join(dir, '.claude/agents/local-reviewer.md'), '---\nname: local-reviewer\ndescription: Reviews a change.\n---\n\nReview it.\n');
  writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({ plugins: ['github:acme/aidrian#main::path:plugins/aidrian'] }));
  mkdirSync(path.join(dir, TARGET_FOLDER), { recursive: true });
  const named = path.join(dir, TARGET_FOLDER, 'we\nird\u001b[31m.md');
  // Unreadable as the filesystem makes it, not as a stub does, and unreadable for **every** user: one byte past the
  // 64 KiB definition cap, which `readDefinition` turns away on its own size before it opens anything. Mode 000 was
  // the obvious fixture and the wrong one -- a root-run container reads it through the usual DAC override, discovery
  // then emits no refusal, and the case fails for a reason that has nothing to do with the escape it is about. Any
  // read this reader refuses reaches the same line; this is the one no privilege undoes.
  writeFileSync(named, `---\nname: weird\ndescription: Theirs.\n---\n\n${'x'.repeat(64 * 1024)}\n`);
  // No privilege is in play: this very user can open the file, and the reader refuses it all the same.
  assert.equal(readFileSync(named, 'utf8').startsWith('---\n'), true, 'the fixture is readable, and refused for its size');
  const result = await run(['check'], dir);
  assert.equal(result.status, 0, result.stderr);
  const line = result.stderr.split('\n').find((each) => each.includes('no agent of this project can be registered'));
  assert.match(line ?? '', /^warning: OpenCode is set up here, and no agent of this project can be registered for it: \.opencode\/agents\/we\\u000aird\\u001b\[31m\.md: cannot be read, so which role it defines is unknown$/u);
  // No raw control character anywhere in the output, and no line of the project's own forged beside the warning.
  assert.doesNotMatch(result.stderr, /[\u0000-\u0008\u000b-\u001f]/u);
  assert.equal(result.stderr.split('\n').filter((each) => each.includes('ird')).length, 1, result.stderr);
});

// The project-agent inventory is a warning, so a read of it that fails is reported and never raised: with `.opencode`
// a regular file, statting `.opencode/opencode.json` fails with ENOTDIR, and an exception there would turn a
// warning-only check into a failing command.
test('check reports an unreadable project-agent inventory as a warning, and still exits 0', async (t) => {
  const dir = exampleRepo(t);
  mkdirSync(path.join(dir, '.claude/agents'), { recursive: true });
  writeFileSync(path.join(dir, '.claude/agents/local-reviewer.md'), '---\nname: local-reviewer\ndescription: Reviews a change.\n---\n\nReview it.\n');
  writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({ plugins: ['github:acme/aidrian#main::path:plugins/aidrian'] }));
  writeFileSync(path.join(dir, '.opencode'), 'not a folder\n');
  const result = await run(['check'], dir);
  assert.equal(result.status, 0, result.stderr);
  const line = result.stderr.split('\n').find((each) => each.includes('no agent of this project can be registered'));
  assert.match(line ?? '', /^warning: OpenCode is set up here, and no agent of this project can be registered for it: \.opencode\/agent: \.opencode is not a regular directory/u);
});

// Config alone cannot confirm that session guards run. The clause after the shared sentence is what the install itself
// asks for, read from the plugin entry's options alone (lib/hosts/opencode-setup.mjs sessionGuardsOption), the sentence
// after it names the guards no route runs there, and the ending follows from the clause. The pattern is built from the
// adapter's own `what`, so it matches every state, and the assertions below read each state's own clause and ending.
const OPENCODE = HOSTS.find((host) => host.capabilities?.guardRoutes);
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const OFF_ENDING = 'Work there only in a task worktree, and never merge from it (docs/providers/opencode.md#limits)';
const GATE_ENDING = 'Work there only in a task worktree, and merge from it only when `aidrian pr auto-merge --check --json` permits that pull request, which it refuses on this host unless a guard of a registered setup judged a call of that session lately (docs/providers/opencode.md#limits)';
const UNGUARDED = new RegExp(`^warning: OpenCode is set up here, and ${escaped(OPENCODE.capabilities.unguarded.what)}\\. [^\\n]+\\. (?:${escaped(OFF_ENDING)}|${escaped(GATE_ENDING)})$`, 'mu');
const unguardedCount = (stderr) => stderr.match(new RegExp(UNGUARDED.source, 'gmu'))?.length ?? 0;
const unguardedLine = (stderr) => stderr.split('\n').find((line) => UNGUARDED.test(line)) ?? '';
// The scripts the warning names as not running, read back from the line.
const namedUnrun = (line) => /The guards this copy of the plugin leaves unrouted there[^:]*: ([^.]+(?:\.mjs(?:, [^.]+\.mjs)*))\./u.exec(line)?.[1].split(', ') ?? [];

// The three install states of this host's optional guards, each checked on its own, since one answer for all three is
// how a reader takes a configured option for a running one (docs/providers/opencode.md#limits). The check reads config
// files alone (lib/hosts/opencode-setup.mjs capabilities.setUp): it reports what an install is configured for, and
// never that a guard callback is live. Each fixture is written as its own config and read back in full, so the day one
// state stops reporting as it does here, this says which.
const INSTALLS = Object.freeze({
  // 1. The default install: the plugin named as a bare string, no options, so the guard set is never registered.
  default: '{ "plugins": ["aidrian"] }',
  // 2. Opted in, setup succeeded: the object form with the one boolean that turns the extra checks on.
  optedIn: JSON.stringify({ plugins: [{ package: 'aidrian', options: { sessionGuards: true } }] }),
  // 3. Opted in, setup registered nothing: the same option against a package reference that resolves to nothing on
  // this machine, so OpenCode loads no plugin of this name and no callback of the guard set exists. On disk this is a
  // different install from the one above; to a reader of config files it is not.
  setupFailed: JSON.stringify({ plugins: [{ package: '/aidrian-absent-install/plugins/aidrian', options: { sessionGuards: true } }] }),
});

test('check reports the default install, an opted-in install and a setup that registered nothing', async (t) => {
  const dir = exampleRepo(t);
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  // The control: with no OpenCode config here, the check claims nothing about this host at all.
  assert.deepEqual(await run(['check'], dir).then(({ status, stderr }) => [status, stderr]), [0, ''], 'no OpenCode config');
  mkdirSync(path.join(dir, '.opencode'));
  const reported = {};
  for (const [state, text] of Object.entries(INSTALLS)) {
    writeFileSync(path.join(dir, '.opencode/opencode.jsonc'), text);
    const { status, stdout, stderr } = await run(['check'], dir);
    assert.equal(status, 0, `${state}: ${stderr}`);
    assert.match(stderr, UNGUARDED, state);
    assert.equal(unguardedCount(stderr), 1, `${state}: once`);
    // No line of the report claims a guard ran, on any of the three.
    assert.doesNotMatch(`${stdout}${stderr}`, /guards? (?:is|are) (?:active|running|live)|registered the guard/u, state);
    reported[state] = stderr;
  }
  // The uncovered paths, named as uncovered in the one line every state prints, so a reader of the check learns them
  // without opening the guide: an independent shell, a plugin loaded after this one, and a setup that registered nothing.
  for (const uncovered of ['Independent shells', 'later plugins', 'setup failures']) {
    assert.ok(reported.default.includes(uncovered), `${uncovered} is named uncovered`);
  }
  // What each state says of itself, from the entry's `options` alone (lib/hosts/opencode-setup.mjs sessionGuardsOption):
  // the two states a config file can tell apart print different clauses, and neither says a callback is live.
  assert.match(reported.default, /under the same gaps\. This install asks for none of them\. The guards this copy of the plugin leaves unrouted there: /u);
  assert.match(reported.optedIn, /under the same gaps\. This install asks for them, which no config file can show took effect\. The guards this copy of the plugin leaves unrouted there even once its setup registered: /u);
  assert.notEqual(reported.optedIn, reported.default, 'an opted-in install no longer reports as the default one');
  // State 3 keeps no clause of its own, and this is not a gap left unnoticed: whether a registration took effect is in
  // no config file, so an opt-in whose setup registered nothing reports as the opt-in it is written as. The line above
  // names that path uncovered rather than claiming anything about it, which is what `setup failures` is doing there.
  assert.equal(reported.setupFailed, reported.optedIn, 'a setup that registered nothing reports as the opt-in it is written as');
  // Each state's ending: the default keeps the one it always had, and the opt-in is told the merge gate decides.
  assert.ok(unguardedLine(reported.default).endsWith(` ${OFF_ENDING}`), reported.default);
  assert.ok(unguardedLine(reported.optedIn).endsWith(` ${GATE_ENDING}`), reported.optedIn);
});

// The guards each install leaves unrun, derived from the route registry the bridge runs by (opencode/routes.mjs) and the
// blocking scripts of hooks.json, never from a list this file keeps: the warning names exactly those, and no script
// that runs, the prompt hook and the compaction checklist among them, since they run through stand-ins that never refuse.
const HOOKS_JSON = JSON.parse(readFileSync(path.join(ROOT, 'plugins/aidrian/hooks/hooks.json'), 'utf8')).hooks;
const BLOCKING = ['PreToolUse', 'UserPromptSubmit', 'Stop', 'SubagentStop', 'PreCompact'];
const blockingOf = () => BLOCKING.flatMap((event) => (HOOKS_JSON[event] ?? []).flatMap((group) => group.hooks.map((hook) => ({ event, script: /scripts\/([\w-]+\.mjs)/u.exec(hook.command)[1] }))));
const unrunBy = (rows) => [...new Set(blockingOf().filter(({ event, script }) => !OPENCODE.capabilities.guardRoutes.standIns.includes(script) &&
  !rows.some((row) => row.event === event && row.script === script)).map(({ script }) => script))];

test('check names each OpenCode guard that does not run, for the default install and the opt-in warning', async (t) => {
  const { GUARDS, SESSION_GUARDS } = await import('../plugins/aidrian/opencode/routes.mjs');
  const dir = exampleRepo(t);
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  mkdirSync(path.join(dir, '.opencode'));
  const named = {};
  for (const [state, text] of [['default', INSTALLS.default], ['optedIn', INSTALLS.optedIn]]) {
    writeFileSync(path.join(dir, '.opencode/opencode.jsonc'), text);
    const { status, stderr } = await run(['check'], dir);
    assert.equal(status, 0, stderr);
    named[state] = namedUnrun(unguardedLine(stderr));
  }
  assert.deepEqual(named.default, unrunBy(GUARDS), 'the default install names every blocking script GUARDS leaves unrouted');
  assert.deepEqual(named.optedIn, unrunBy(SESSION_GUARDS), 'the opt-in names every blocking script SESSION_GUARDS leaves unrouted');
  // The members the plan names, so a registry that routed nothing at all cannot pass by agreeing with itself.
  for (const script of ['hook-agent-gates.mjs', 'hook-bash.mjs', 'hook-write.mjs', 'hook-mcp-github.mjs', 'hook-tracker-pre.mjs', 'hook-ask.mjs', 'hook-agent-pre.mjs', 'hook-enter-worktree.mjs']) {
    assert.ok(named.default.includes(script), `the default install names ${script}`);
  }
  assert.deepEqual(named.optedIn.toSorted(), ['hook-agent-pre.mjs', 'hook-enter-worktree.mjs']);
  // No warning names a script that runs: neither the stand-ins nor a routed guard.
  for (const [state, scripts] of Object.entries(named)) {
    for (const script of ['hook-prompt.mjs', 'hook-compact.mjs', 'hook-stop.mjs', 'hook-subagent-stop.mjs']) assert.ok(!scripts.includes(script), `${state} names ${script}, which runs`);
  }
  // Each stand-in is a blocking script of hooks.json that no registry row routes, so the list cannot go stale unread.
  for (const script of OPENCODE.capabilities.guardRoutes.standIns) {
    assert.ok(blockingOf().some((each) => each.script === script), `${script} is a blocking script of hooks.json`);
    assert.ok(!SESSION_GUARDS.some((row) => row.script === script), `${script} is routed by no registry row`);
  }
});

// The claim derived from the function: a row added to a copy of SESSION_GUARDS changes what the opt-in warning names.
test('a row added to a copy of SESSION_GUARDS changes the opt-in warning', async () => {
  const { GUARDS, SESSION_GUARDS } = await import('../plugins/aidrian/opencode/routes.mjs');
  const { unguardedWarnings } = await import('../plugins/aidrian/lib/tracker-check.mjs');
  const host = (sessionGuards) => ({ ...OPENCODE, capabilities: { ...OPENCODE.capabilities, setUp: () => true,
    sessionGuardsOption: () => ({ sessionGuards: 'on', unread: [] }), guardRoutes: { ...OPENCODE.capabilities.guardRoutes, guards: GUARDS, sessionGuards } } });
  const [before] = unguardedWarnings({ env: {}, hosts: [host(SESSION_GUARDS)], root: '/' });
  const added = [...SESSION_GUARDS, { event: 'PreToolUse', script: 'hook-agent-pre.mjs', fixture: 'agent-pre' }];
  const [after] = unguardedWarnings({ env: {}, hosts: [host(added)], root: '/' });
  assert.notEqual(after, before);
  assert.deepEqual(namedUnrun(before).toSorted(), ['hook-agent-pre.mjs', 'hook-enter-worktree.mjs']);
  assert.deepEqual(namedUnrun(after), ['hook-enter-worktree.mjs']);
});

// The adapter's rows are the bridge's own: the leaf the adapter imports is the one the bridge's registry re-exports.
test('the OpenCode adapter reads the route rows the bridge runs by', async () => {
  const routes = await import('../plugins/aidrian/opencode/routes.mjs');
  assert.equal(OPENCODE.capabilities.guardRoutes.guards, routes.GUARDS);
  assert.equal(OPENCODE.capabilities.guardRoutes.sessionGuards, routes.SESSION_GUARDS);
  assert.equal(OPENCODE.capabilities.guardRoutes.standIns, routes.STAND_INS);
});

// A hooks file the check cannot read is named as the read that failed, never rendered as a list with nothing in it, and
// the rest of the warning, its clause and its ending, stays as it is.
test('the OpenCode warning names a hooks file it could not read instead of dropping the guard list', async (t) => {
  const { unguardedWarnings } = await import('../plugins/aidrian/lib/tracker-check.mjs');
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-check-manifest-')));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const host = { ...OPENCODE, capabilities: { ...OPENCODE.capabilities, setUp: () => true, sessionGuardsOption: () => ({ sessionGuards: 'off', unread: [] }) } };
  const invalid = path.join(dir, 'hooks.json');
  writeFileSync(invalid, '{ "hooks": ');
  // Shapes that parse but that the list would read wrong, each written to its own file: a `hooks` array, a `hooks`
  // string, a blocking hook with no command, and a blocking command that names no script.
  const shaped = (name, hooks) => {
    const file = path.join(dir, `${name}.json`);
    writeFileSync(file, JSON.stringify({ hooks }));
    return file;
  };
  const handler = (hook, event = 'PreToolUse', group = { matcher: 'Bash' }) => ({ [event]: [{ ...group, hooks: [hook] }] });
  const real = 'node "$CLAUDE_PLUGIN_ROOT/scripts/hook-bash.mjs"';
  const command = (text) => handler(text === undefined ? { type: 'command', timeout: 5 } : { type: 'command', command: text, timeout: 5 });
  const form = (text) => `PreToolUse hook ${JSON.stringify(text)}: the OpenCode bridge runs only node "$CLAUDE_PLUGIN_ROOT/scripts/<name>.mjs", then --flag arguments`;
  const unknown = (event) => `${JSON.stringify(event)} is no hook event this plugin knows (lib/hook-manifest.mjs HOOK_EVENTS)`;
  // A key with a newline and a terminal control character in it, which the warning must quote, never print raw.
  const forged = 'Pre\nToolUse\u001b[31m';
  const shapes = [
    [shaped('array', []), '"hooks" must be an object of events'], [shaped('string', 'hooks'), '"hooks" must be an object of events'],
    [shaped('groups', { PreToolUse: 'hook-bash.mjs' }), 'PreToolUse must be a list of hook groups'],
    [shaped('no-command', command(undefined)), 'PreToolUse hook undefined: the OpenCode bridge runs only node "$CLAUDE_PLUGIN_ROOT/scripts/<name>.mjs", then --flag arguments'],
    [shaped('no-script', command('node "$PLUGIN/bin/aidrian" check')), form('node "$PLUGIN/bin/aidrian" check')],
    // A handler of another type carrying a command, a script path only an argument names, a shell operator after the
    // command, a misspelled event, and a forged key.
    [shaped('prompt-type', handler({ type: 'prompt', command: real, timeout: 5 })), `PreToolUse hook ${JSON.stringify(real)}: type must be "command", not "prompt"`],
    [shaped('echo', command(`echo ${real}`)), form(`echo ${real}`)],
    [shaped('trailing', command(`${real}; rm -rf /`)), form(`${real}; rm -rf /`)],
    [shaped('misspelled', handler({ type: 'command', command: real, timeout: 5 }, 'PreTooluse')), unknown('PreTooluse')],
    [shaped('forged', handler({ type: 'command', command: real, timeout: 5 }, forged)), unknown(forged)],
    // Declarations the route build refuses though the command is sound: a tool-event group with no matcher, a handler or
    // group field the bridge cannot honour, an invalid matcher, and a timeout that is no positive number of seconds.
    [shaped('no-matcher', handler({ type: 'command', command: real, timeout: 5 }, 'PreToolUse', {})),
      'PreToolUse: a group with no matcher runs on every tool on Claude Code and on none on OpenCode; say "*" to mean every tool'],
    [shaped('handler-field', handler({ type: 'command', command: real, timeout: 5, async: true })), `PreToolUse hook ${JSON.stringify(real)}: field "async" is one the OpenCode bridge cannot honour`],
    [shaped('group-field', handler({ type: 'command', command: real, timeout: 5 }, 'PreToolUse', { matcher: 'Bash', if: 'x' })),
      `PreToolUse group of ${JSON.stringify(real)}: field "if" is one the OpenCode bridge cannot honour`],
    [shaped('matcher', handler({ type: 'command', command: real, timeout: 5 }, 'PreToolUse', { matcher: 'Edit, Write' })),
      'PreToolUse: matcher "Edit, Write" holds a comma or whitespace, which a host may read as a list; separate names with "|"'],
    // A matcher that does not compile, holding ESC and DEL: the engine's own message would repeat both raw.
    [shaped('uncompilable', handler({ type: 'command', command: real, timeout: 5 }, 'PreToolUse', { matcher: 'Bash(\u001b\u007f' })),
      'PreToolUse: matcher "Bash(\\u001b\\u007f" is no regular expression this host can compile'],
    [shaped('timeout', handler({ type: 'command', command: real, timeout: 0 })),
      `PreToolUse hook ${JSON.stringify(real)}: timeout must be a positive number of seconds, at most 2147483.647`]];
  const cases = [[invalid, 'it is no JSON document'], [path.join(dir, 'absent.json'), 'it does not exist'], ...shapes];
  for (const [manifest, why] of cases) {
    const [line] = unguardedWarnings({ env: {}, hosts: [host], root: '/', manifest });
    assert.doesNotMatch(line, /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u, 'no raw control character or line break reaches the line');
    assert.ok(line.includes(` Which guards this copy of the plugin leaves unrouted there is unknown: its hooks file ${manifest} could not be read (${why}).`), line);
    assert.deepEqual(namedUnrun(line), [], 'no list is named off a file that was not read');
    assert.ok(line.includes('This install asks for none of them.'), 'the clause stays');
    assert.ok(line.endsWith(` ${OFF_ENDING}`), 'the ending stays');
  }
  // The check reads a manifest exactly when the route build would: each shape is refused by both, for the same reason.
  const { renderRoutes } = await import('../scripts/build.mjs');
  for (const [manifest, why] of shapes) {
    assert.throws(() => renderRoutes(manifest), (error) => error.message.endsWith(`: ${why}`), `the build refuses ${path.basename(manifest)} for the same reason`);
  }
  assert.doesNotThrow(() => renderRoutes(shaped('sound', handler({ type: 'command', command: real, timeout: 5 }))), 'a sound manifest builds');
  const [read] = unguardedWarnings({ env: {}, hosts: [host], root: '/' });
  assert.doesNotMatch(read, /could not be read/u, 'the copy`s own hooks file is read');
  assert.ok(namedUnrun(read).length > 0, read);
});

// Each state's ending, read from the function with the state alone varied: the default install keeps its ending byte
// for byte, an install that asks for the guards or whose answer could not be read is told the merge gate decides, and a
// host with no reader, or one whose reader throws, keeps today's warning whole. Every state keeps the worktree half.
test('the OpenCode warning ends by install state, and the on-state ending names the merge gate', async () => {
  const { unguardedWarnings } = await import('../plugins/aidrian/lib/tracker-check.mjs');
  const doc = OPENCODE.capabilities.unguarded.doc;
  const line = (sessionGuardsOption) => {
    const capabilities = { ...OPENCODE.capabilities, setUp: () => true, sessionGuardsOption };
    if (sessionGuardsOption === undefined) delete capabilities.sessionGuardsOption;
    return unguardedWarnings({ env: {}, hosts: [{ ...OPENCODE, capabilities }], root: '/' })[0];
  };
  const today = `OpenCode is set up here, and ${OPENCODE.capabilities.unguarded.what}. Work there only in a task worktree, and never merge from it (${doc})`;
  const states = {
    off: line(() => ({ sessionGuards: 'off', unread: [] })),
    on: line(() => ({ sessionGuards: 'on', unread: [] })),
    unknown: line(() => ({ sessionGuards: 'unknown', unread: [{ file: '/x/opencode.json', why: 'it is no JSONC document' }] })),
    none: line(undefined),
    throws: line(() => { throw new Error('unreadable'); }),
  };
  assert.ok(states.off.endsWith(` ${OFF_ENDING}`), states.off);
  assert.ok(states.on.endsWith(` ${GATE_ENDING}`), states.on);
  assert.ok(states.unknown.endsWith(` ${GATE_ENDING}`), states.unknown);
  assert.ok(states.unknown.includes('Its config /x/opencode.json could not be read'), 'the unknown state still names each unread file');
  assert.ok(states.on.includes('This install asks for them, which no config file can show took effect.'), states.on);
  assert.equal(states.none, today, 'a host with no reader keeps today`s warning');
  assert.equal(states.throws, today, 'a host whose reader throws keeps today`s warning');
  for (const [state, text] of Object.entries(states)) assert.ok(text.includes('Work there only in a task worktree'), state);
  for (const state of ['on', 'unknown']) {
    assert.ok(!states[state].includes('never merge from it'), `${state}: no "never merge from it"`);
    assert.doesNotMatch(states[state], /guards? (?:is|are) (?:active|running|live)|a merge is permitted|permits this merge/u, `${state}: claims no guard runs and no merge is permitted`);
  }
});

// The sticky `unknown`: a config file that could not be read could have been the one carrying the entry, so an install
// found elsewhere reports its own option as unknown rather than as asked for or not. Reporting `off` here would tell an
// operator their install asks for no guards off a file nobody could parse.
test('check says an install\'s guards option could not be read, not that it asks for none', async (t) => {
  const dir = exampleRepo(t);
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  mkdirSync(path.join(dir, '.opencode'));
  // One config that is read whole and asks nothing, so this host is set up here, and one above it that is not.
  writeFileSync(path.join(dir, '.opencode/opencode.jsonc'), INSTALLS.default);
  const unreadable = path.join(dir, 'opencode.json');
  writeFileSync(unreadable, INSTALLS.optedIn.slice(0, -2));
  const { status, stderr } = await run(['check'], dir);
  assert.equal(status, 0, stderr);
  assert.match(stderr, UNGUARDED);
  assert.equal(unguardedCount(stderr), 1, 'once');
  assert.ok(stderr.includes(`Its config ${unreadable} could not be read, so whether this install asks for them is unknown.`), stderr);
  assert.doesNotMatch(stderr, /asks for none of them/u, 'an unread file is not an install that asks for nothing');
});

// The refusal: a config file this check cannot read whole says nothing about the install behind it, so the check must
// say that read failed. Reporting absence instead makes the loudest state of the three - guards asked for, nothing
// registered, a config no one can parse - look exactly like a machine where this host is not installed.
test('check refuses an OpenCode config it cannot read whole instead of reporting the host as absent', async (t) => {
  const dir = exampleRepo(t);
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  const absent = await run(['check'], dir);
  assert.deepEqual([absent.status, absent.stderr], [0, ''], 'the control: this host is not set up here');
  mkdirSync(path.join(dir, '.opencode'));
  // A config that names this plugin and asks for the guards, truncated before it closes: nothing in it can be trusted,
  // and `capabilities.setUp` answers false for it, the same false it answers for a machine with no such config.
  writeFileSync(path.join(dir, '.opencode/opencode.jsonc'), `${INSTALLS.optedIn.slice(0, -2)}`);
  const { status, stderr } = await run(['check'], dir);
  assert.equal(status, 0, stderr);
  assert.match(stderr, /^warning: host\.config: OpenCode's config .*opencode\.jsonc could not be read whole \(it is no JSONC document\), so whether it sets this plugin up here, .*is unknown; read it, or remove it, and run this check again$/mu);
  assert.notEqual(stderr, absent.stderr, 'an unreadable config is not the silence a missing one gets');
  // It makes no claim about the guards either: an unread config supports neither state, so it names none.
  assert.equal(unguardedCount(stderr), 0, 'no install state is reported off an unread config');
  // The subject of the refusal is what was being read. This project configures no tracker, so a refusal that names a
  // tracker connection sends its reader looking for a key the project does not have.
  const refusal = stderr.split('\n').find((line) => line.includes('host.config:')) ?? '';
  assert.doesNotMatch(refusal, /tracker/iu, 'the refusal names no tracker where the project configures none');
  assert.match(refusal, /whether it sets this plugin up here, and what it asks this plugin for, is unknown/u);
});

// `capabilities.setUp` and the config reader behind it read only the variables that locate OpenCode's config files, and
// no host-detection variable, so the answer is the same whichever host's shell runs the check. Without that, a project
// would be told it is unguarded by one teammate's host and clean by another's.
test('check gives the same install answer and the same refusal whichever host runs it', async (t) => {
  const dir = exampleRepo(t);
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  mkdirSync(path.join(dir, '.opencode'));
  const file = path.join(dir, '.opencode/opencode.jsonc');
  const asHost = (host) => cliCall(['check'], { cwd: dir, env: { ...process.env, XDG_STATE_HOME: XDG, ...Object.fromEntries(host.detectVars.map((name) => [name, '1'])) } });
  for (const [label, text] of [['an opted-in install', INSTALLS.optedIn], ['a config that cannot be read', INSTALLS.optedIn.slice(0, -2)]]) {
    writeFileSync(file, text);
    const answers = [];
    for (const host of HOSTS) answers.push((await asHost(host)).stderr);
    assert.ok(answers[0] !== '', `${label}: the check says something about it`);
    assert.deepEqual([...new Set(answers)], [answers[0]], `${label}: every host reads it the same`);
  }
});

// A plugin OpenCode loads after this one may change a call's `tool` or `input` once the guards have answered, a
// residual the host owns and no install closes (docs/providers/opencode.md#limits). The install that carries it stands
// in the same config files the check already reads, so the check names those entries instead of leaving a reader to
// work them out, and claims nothing about what any of them did.
test('check names the OpenCode plugin entries ordered after this one, and claims nothing about them', async (t) => {
  const dir = exampleRepo(t);
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  mkdirSync(path.join(dir, '.opencode'));
  const file = path.join(dir, '.opencode/opencode.jsonc');
  const entries = (...plugins) => JSON.stringify({ plugins });
  // The control: an entry ordered before this one loads before it, so the check says nothing of it.
  writeFileSync(file, entries('oh-my-opencode', 'aidrian'));
  const before = await run(['check'], dir);
  assert.equal(before.status, 0, before.stderr);
  assert.match(before.stderr, UNGUARDED, 'this host is set up here either way');
  assert.doesNotMatch(before.stderr, /^warning: host\.plugins:/mu, 'an entry before this one is no entry after it');
  writeFileSync(file, entries('oh-my-opencode', 'aidrian', 'opencode-notify', { package: 'opencode-copilot' }));
  const { status, stdout, stderr } = await run(['check'], dir);
  assert.equal(status, 0, stderr);
  assert.match(stderr, /^warning: host\.plugins: OpenCode's config orders 2 plugin entries after this plugin's here, "opencode-notify", "opencode-copilot": each loads after this plugin, so each may change a call's tool or input once its guards have answered\. This reads config files alone, so whether one of them ran, or changed a call, is in none of them and is not claimed here\. \(docs\/providers\/opencode\.md#limits\)$/mu);
  // Nothing in the report claims one of them is live, ran, or touched a call: config files hold none of that.
  assert.doesNotMatch(`${stdout}${stderr}`, /opencode-notify[^\n]*(?:is active|is running|changed a call's|mutated)/u);
});

// OpenCode reads the config of every folder above the one a session starts in, so a project nested below a folder
// whose config names this plugin is set up too.
test('check finds OpenCode set up by the config of a folder above the project', async (t) => {
  const outer = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-check-outer-')));
  t.after(() => rmSync(outer, { recursive: true, force: true }));
  const dir = path.join(outer, 'work', 'app');
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', dir]);
  for (const entry of ['.aidrian', 'docs', '.gitignore']) cpSync(path.join(EXAMPLE, entry), path.join(dir, entry), { recursive: true });
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  assert.doesNotMatch((await run(['check'], dir)).stderr, UNGUARDED, 'no OpenCode config');
  mkdirSync(path.join(outer, '.opencode'));
  writeFileSync(path.join(outer, '.opencode/opencode.json'), JSON.stringify({ plugins: ['github:acme/aidrian#main::path:plugins/aidrian'] }));
  assert.match((await run(['check'], dir)).stderr, UNGUARDED, 'the .opencode folder two folders above');
});

test('check finds OpenCode set up by the config file OPENCODE_CONFIG names', async (t) => {
  const dir = exampleRepo(t);
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  const elsewhere = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-check-config-')));
  t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
  const file = path.join(elsewhere, 'team.jsonc');
  writeFileSync(file, '{ "plugins": ["aidrian"], }');
  const checked = (env) => cliCall(['check'], { cwd: dir, env: { ...process.env, XDG_STATE_HOME: XDG, ...env } });
  assert.doesNotMatch((await checked({})).stderr, UNGUARDED, 'with no OPENCODE_CONFIG');
  assert.match((await checked({ OPENCODE_CONFIG: file })).stderr, UNGUARDED, 'the file OPENCODE_CONFIG names');
  assert.doesNotMatch((await checked({ OPENCODE_CONFIG: 'team.jsonc' })).stderr, UNGUARDED, 'a relative OPENCODE_CONFIG names no file');
});

test('state prints the state folder, with or without a project folder', async (t) => {
  const dir = exampleRepo(t);
  // As a process, so the state command stays tested through bin/aidrian's own entry.
  const { status, stdout } = runProcess(['state'], path.join(dir, 'docs'));
  assert.equal(status, 0);
  assert.match(stdout.trim(), STATE);
  assert.equal(stdout.trim(), stateLine((await run(['check'], dir)).stdout));
  assert.match((await run(['state'], tmpdir())).stdout.trim(), STATE);
});

// What the `lesson-triage` re-check step tells a session to run to prove which project a folder is
// (plugins/aidrian/skills/lesson-triage/references/recheck.md). The two cases below take the command out of that text
// and derive its answer from lib/project.mjs, so a renamed flag fails the first and a changed id the second.
const RECHECK = path.join(ROOT, 'plugins/aidrian/skills/lesson-triage/references/recheck.md');
const proofCommand = () => /`aidrian state --project <folder>([^`]*)`/u.exec(readFileSync(RECHECK, 'utf8'))?.[1].trim().split(' ') ?? [];

test('state --id answers which project a folder is, where a configured state.dir keeps the id out of the folder path', async (t) => {
  const flags = proofCommand();
  assert.deepEqual(flags, ['--id'], 'the re-check step proves a folder with aidrian state --project <folder> --id');
  const dir = exampleRepo(t);
  const id = projectId(projectAt(dir));
  assert.match(id, /^[a-z0-9-]+-[0-9a-f]{8}$/u, 'the id lib/project.mjs computes has the documented shape');
  const asked = await run(['state', '--project', dir, ...flags]);
  assert.deepEqual([asked.status, asked.stdout.trim(), asked.stderr], [0, id, ''], 'the command prints that id');
  // The default folder ends in the id, which is why reading it off the path looked safe.
  assert.equal(path.basename((await run(['state', '--project', dir])).stdout.trim()), id, 'the default folder ends in the id');

  // With state.dir set, the folder is named by the config: its last segment is no project's id, so the old proof,
  // which compared that segment, refused this folder, which is the right one. The asked id is unchanged.
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: '../moved-state' } }));
  assert.equal(path.basename((await run(['state', '--project', dir])).stdout.trim()), 'moved-state', 'state.dir names the folder');
  const moved = await run(['state', '--project', dir, ...flags]);
  assert.deepEqual([moved.status, moved.stdout.trim(), moved.stderr], [0, id, ''], 'and the id is still the one the project has');
  assert.notEqual(path.basename((await run(['state', '--project', dir])).stdout.trim()), moved.stdout.trim(), 'which the folder path no longer carries');
});

test('state --id prints no id for a folder that is not on this machine, where the folder form still answers', async (t) => {
  const dir = exampleRepo(t);
  const gone = path.join(dir, 'no-such-project');
  const refused = await run(['state', '--project', gone, ...proofCommand()]);
  assert.deepEqual([refused.status, refused.stdout], [1, ''], 'no id is printed, and the exit code says so');
  assert.equal(refused.stderr, `cannot read the project id: ${gone} is not a folder on this machine\n`, 'and it names the read that failed');
  // Attribution: the same path through the folder form answers, so the refusal above is the id read's own and not the
  // command refusing the path.
  const folder = await run(['state', '--project', gone]);
  assert.deepEqual([folder.status, folder.stderr], [0, ''], 'the folder form answers for the same path');
  // The folder checked is the folder looked up. A `..` after a link reaches one folder and collapses to another, and
  // the lookup collapses it lexically, so the check has to collapse it the same way: `<dir>/link/../sibling` reaches
  // `<dir>/under/sibling`, which is there, and collapses to `<dir>/sibling`, which is not.
  mkdirSync(path.join(dir, 'under/sibling'), { recursive: true });
  symlinkSync(path.join(dir, 'under/here'), path.join(dir, 'link'));
  mkdirSync(path.join(dir, 'under/here'));
  // Written out, not through path.join, which collapses the `..` itself: the command reads what argv holds.
  const crossing = `${path.join(dir, 'link')}/../sibling`;
  assert.equal(statSync(crossing).isDirectory(), true, 'the given path reaches a folder that is there');
  assert.equal(existsSync(path.resolve(crossing)), false, 'and collapses to one that is not');
  const crossed = await run(['state', '--project', crossing, ...proofCommand()]);
  assert.deepEqual([crossed.status, crossed.stdout], [1, ''], 'no id is read for the folder the path collapses to');
  assert.equal(crossed.stderr, `cannot read the project id: ${path.resolve(crossing)} is not a folder on this machine\n`, 'and the refusal names that folder');

  // `--project ''` names no folder, and an empty path resolves to the session's own: a checkout variable left unset
  // and passed quoted would otherwise be answered with the id of wherever the session happens to sit.
  const blank = await run(['state', '--project', '', ...proofCommand()], dir);
  assert.deepEqual([blank.status, blank.stdout], [1, ''], 'an empty --project is no folder, not this one');
  assert.equal(blank.stderr, 'cannot read the project id: --project was given no folder\n', 'and it names what was missing');
  assert.equal((await run(['state', ...proofCommand()], dir)).stdout.trim(), projectId(projectAt(dir)), 'while no --project at all still names this folder');

  // The step that reads this command leaves such a folder unmatched rather than falling back to the folder path.
  const text = readFileSync(RECHECK, 'utf8');
  assert.doesNotMatch(text, /last segment of\s+`aidrian state --project <folder>` is that project's id/u, 'the step no longer reads the id off the state folder path');
  assert.match(text, /leaves its fix\nunchecked/u, 'and an unmatched folder still leaves the fix unchecked');
});

test('check names the missing .gitignore line for the local sources file, and for a state folder inside the repository', async (t) => {
  const dir = exampleRepo(t);
  writeFileSync(path.join(dir, '.gitignore'), '');
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: '.state' } }));
  const { status, stdout, stderr } = await run(['check'], dir);
  assert.deepEqual([status, stdout], [1, '']);
  assert.equal(
    stderr,
    `warning: ${insideText(dir)}\n` +
      '.aidrian.local.json is not git-ignored: add the line ".aidrian.local.json" to .gitignore, or run aidrian init\n' +
      '.state/ is not git-ignored: in .aidrian/config.json set "state": { "dir": null } to move the state folder out of the repository, or while it stays add the line ".state/" to .gitignore, or run aidrian init\n' +
      '.worktrees/ is not git-ignored: add the line ".worktrees/" to .gitignore, or run aidrian init\n',
  );
  assert.match((await run(['init'], dir)).stdout, /^added to \.gitignore: \.aidrian\.local\.json, \.state\/, \.worktrees\/\n/);
  assert.equal(stateLine((await run(['check'], dir)).stdout), path.join(dir, '.state'));
});

test('a nested project ignores a state folder outside it in the repository root .gitignore', async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-check-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', dir]);
  mkdirSync(path.join(dir, 'app/.aidrian'), { recursive: true });
  writeFileSync(path.join(dir, 'app/.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: '.state' } }));
  const init = await run(['init'], path.join(dir, 'app'));
  assert.equal(init.stdout, 'added to .gitignore: .aidrian.local.json\nadded to ../.gitignore: .state/, .worktrees/\n' +
    'next: add a knowledge index with aidrian-knowledge init <folder of docs>, then run aidrian check\n');
  assert.equal(readFileSync(path.join(dir, '.gitignore'), 'utf8'), '.state/\n.worktrees/\n');
  const checked = await run(['check'], path.join(dir, 'app'));
  assert.equal(checked.status, 0);
  assert.equal(checked.stderr, `warning: ${insideText(dir)}\n`);
});

test('check warns with the refusal\'s text on a state folder inside the repository, and still passes', async (t) => {
  const dir = exampleRepo(t);
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: '.state' } }));
  await run(['init'], dir);
  const { status, stdout, stderr } = await run(['check'], dir);
  assert.equal(status, 0, stderr);
  assert.equal(stderr, `warning: ${insideText(dir)}\n`);
  assert.deepEqual([ok(stdout), stateLine(stdout)], ['ok: .aidrian (2 buckets, 8 docs)', path.join(dir, '.state')]);
  // A folder outside the repository, or none set, says nothing.
  for (const config of [{ version: 1 }, { version: 1, state: { dir: null } }, { version: 1, state: { dir: '../elsewhere' } }]) {
    writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify(config));
    assert.equal((await run(['check'], dir)).stderr, '', JSON.stringify(config));
  }
});

test('check gives the default state folder inside the repository its own words, and sets no null state.dir as the way out', async (t) => {
  const dir = exampleRepo(t);
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  const env = { ...process.env, XDG_STATE_HOME: path.join(dir, '.machine') };
  const checked = () => cliCall(['check'], { cwd: dir, env });
  const warning = `warning: the default state folder is inside this repository's checkout ${dir}, and the review record is read from it: in .aidrian/config.json, set "state": { "dir": "<path>" } to a folder outside every checkout of this repository, and commit that change alone in its own pull request, which gets no local review record, so the Human merges it, or set this machine's state root, \`$XDG_STATE_HOME\`, to a folder outside them. Once it is outside, on each machine whose folder moved, from a clean checkout on the base branch, move the old folder's contents to the folder \`aidrian state\` prints.\n`;
  const unignored = await checked();
  assert.equal(unignored.status, 1);
  assert.ok(unignored.stderr.startsWith(warning), unignored.stderr);
  assert.match(unignored.stderr, /^\.machine\/aidrian\/projects\/\S+\/ is not git-ignored: add the line /mu);
  assert.doesNotMatch(unignored.stderr, /"dir": null/u);
  writeFileSync(path.join(dir, '.gitignore'), `${readFileSync(path.join(dir, '.gitignore'), 'utf8')}\n.machine/\n`);
  const passing = await checked();
  assert.deepEqual([passing.status, passing.stderr], [0, warning]);
});

test('check from a linked worktree warns about a relative state folder in the main checkout', async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-check-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const main = path.join(dir, 'main');
  const git = (...args) => execFileSync('git', ['-C', main, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args]);
  execFileSync('git', ['init', '-q', '-b', 'main', main]);
  mkdirSync(path.join(main, '.aidrian'));
  writeFileSync(path.join(main, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: '.state' } }));
  writeFileSync(path.join(main, '.gitignore'), '.aidrian.local.json\n.worktrees/\n.state/\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  const tree = path.join(dir, 'tree');
  git('worktree', 'add', '-q', '-b', 'task', tree);
  const { status, stderr, stdout } = await run(['check'], tree);
  assert.equal(status, 0, stderr);
  assert.equal(stderr, `warning: ${insideText(main)}\n`, 'the warning names the main checkout, and the ignore check adds no error');
  assert.equal(stateLine(stdout), path.join(main, '.state'));
});

test('check says nothing of a state folder when git cannot list the checkouts', async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-check-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: '.state' } }));
  writeFileSync(path.join(dir, '.gitignore'), '.aidrian.local.json\n.worktrees/\n.state/\n');
  const outside = await run(['check'], dir);
  assert.deepEqual([outside.status, outside.stderr], [0, ''], 'outside a repository');

  execFileSync('git', ['init', '-q', dir]);
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" worktree list "*) exit 1;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
  const stopped = await cliCall(['check'], { cwd: dir, env: { ...process.env, XDG_STATE_HOME: XDG, PATH: `${bin}:${process.env.PATH}` } });
  assert.deepEqual([stopped.status, stopped.stderr], [0, ''], 'a list git cannot answer');
});

test('init in a linked worktree writes only inside that worktree, never the main checkout .gitignore', async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-check-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const main = path.join(dir, 'main');
  const git = (...args) => execFileSync('git', ['-C', main, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  execFileSync('git', ['init', '-q', '-b', 'main', main]);
  writeFileSync(path.join(main, '.gitignore'), 'node_modules/\n');
  git('add', '.gitignore');
  git('commit', '-q', '-m', 'init');
  const tree = path.join(dir, 'tree');
  git('worktree', 'add', '-q', '-b', 'task', tree);
  const init = await run(['init'], tree);
  assert.equal(init.status, 0, init.stderr);
  assert.equal(readFileSync(path.join(main, '.gitignore'), 'utf8'), 'node_modules/\n', 'the main checkout .gitignore is untouched');
  assert.equal(existsSync(path.join(main, '.aidrian')), false, 'no project folder in the main checkout');
  assert.ok(existsSync(path.join(tree, '.aidrian/config.json')));
  assert.equal(readFileSync(path.join(tree, '.gitignore'), 'utf8'), 'node_modules/\n.aidrian.local.json\n');
  assert.doesNotMatch(init.stdout, /\.\.\/main|\.worktrees/);
  assert.equal((await run(['check'], tree)).status, 0);
});

test('check follows worktrees.dir: a folder inside the project needs a line, one outside the repository needs none', async (t) => {
  const dir = exampleRepo(t);
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, git: { worktrees: { dir: 'trees' } } }));
  assert.equal((await run(['check'], dir)).stderr, 'trees/ is not git-ignored: add the line "trees/" to .gitignore, or run aidrian init\n');
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, git: { worktrees: { dir: '../trees' } } }));
  assert.equal((await run(['check'], dir)).status, 0);
});

test('check names a bad name in config.json, and warns on an unknown one in .aidrian.local.json', async (t) => {
  const dir = exampleRepo(t);
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, names: { human: '' } }));
  writeFileSync(path.join(dir, '.aidrian.local.json'), JSON.stringify({ names: { robot: 'the agent' } }));
  const { status, stdout, stderr } = await run(['check'], dir);
  assert.deepEqual([status, stdout], [1, '']);
  assert.equal(stderr, 'warning: .aidrian.local.json: unknown key "names.robot"\n.aidrian/config.json: "names.human" must be a non-empty string\n');
});

test('check names a bad agent gate in config.json and in .aidrian.local.json', async (t) => {
  const dir = exampleRepo(t);
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, agents: { explorer: { deny: ['Bash(git *)'] } } }));
  writeFileSync(path.join(dir, '.aidrian.local.json'), JSON.stringify({ agents: { main: { only: ['Read'] } } }));
  const { status, stdout, stderr } = await run(['check'], dir);
  assert.deepEqual([status, stdout], [1, '']);
  assert.equal(
    stderr,
    '.aidrian/config.json: "agents.explorer.deny" has "Bash(git *)": Bash(...) takes a command prefix without "*", such as Bash(git push)\n'
      + '.aidrian.local.json: unknown key "agents.main.only"\n',
  );
});

test('check fails on a version this plugin does not read, and reads no index then', async (t) => {
  const dir = exampleRepo(t);
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 2 }));
  writeFileSync(path.join(dir, '.aidrian/knowledge/engineering.json'), '{"a format": "of version 2"}');
  const { status, stderr } = await run(['check'], dir);
  assert.equal(status, 1);
  assert.equal(
    stderr,
    '.aidrian/config.json: project folder version 2; this plugin reads version 1; ' +
      `see ${REPOSITORY}/blob/main/docs/project-folder.md#migrating\n`,
  );
});

test('check warns on a tag outside the vocabulary, untagged docs, and a placeholder description, and still passes', async (t) => {
  const dir = exampleRepo(t);
  const file = path.join(dir, '.aidrian/knowledge/product.json');
  const index = JSON.parse(readFileSync(file, 'utf8'));
  index.description = 'Docs in docs/knowledge/product.';
  index.docs['product-rules.md'].tags = ['prodcut_sensitive', 'billing'];
  index.docs['sharing.md'].tags = [];
  writeFileSync(file, JSON.stringify(index));
  const { status, stderr } = await run(['check'], dir);
  assert.equal(status, 0);
  assert.deepEqual(stderr.split('\n'), [
    'warning: .aidrian/knowledge/product.json: "description" is still the placeholder "Docs in docs/knowledge/product."; say what the bucket covers',
    'warning: docs/knowledge/product/product-rules.md: tag "prodcut_sensitive" is not one the plugin asks for; did you mean "product_sensitive"?',
    'warning: docs/knowledge/product/product-rules.md: tag "billing" is not one the plugin asks for; only a skill or dispatch of your own routes to it',
    'note: 1 of 8 docs have no tags; no agent routes to them',
    '',
  ]);
});

test('check warns when auto-merge is allowed, review.visual is unset, and git tracks a screen file', async (t) => {
  const dir = exampleRepo(t);
  const write = (file, text = '') => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
    execFileSync('git', ['-C', dir, 'add', file]);
  };
  // conditionalChecks keeps the unnamed-skip note off these screen cases, which assert the screen warning alone.
  const config = (extra) => writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, github: { requiredChecks: ['test'], conditionalChecks: ['docs'], autoMerge: { allow: true } }, ...extra }));
  const warning = (count, first) => `warning: github.autoMerge.allow is true and review.visual is unset, so auto-merge can ship screen changes no capture checked (${count}, such as "${first}"): set review.visual.targets to the routes and files of the project's screens\n`;
  const check = async () => {
    const { status, stderr } = await run(['check'], dir);
    assert.equal(status, 0, stderr);
    return stderr;
  };

  config({});
  write('docs/site/index.html', '<p>docs</p>');
  write('src/app/page.test.tsx');
  write('e2e/fixtures/screen.html');
  write('.storybook/preview.tsx');
  assert.equal(await check(), '', 'docs, test, and dot-folder files are not screens');

  write('src/app/page.tsx', 'export default () => null;');
  writeFileSync(path.join(dir, 'src/app/draft.tsx'), '');
  assert.equal(await check(), warning('1 tracked screen file', 'src/app/page.tsx'), 'an untracked file does not count');
  write('src/app/layout.vue');
  assert.equal(await check(), warning('2 tracked screen files', 'src/app/layout.vue'));

  config({ review: { visual: { platform: 'web', targets: [{ files: ['src/app/**'], routes: ['/'] }], viewports: [390, 1024, 1440] } } });
  assert.equal(await check(), '', 'silent with review.visual set');
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, github: { requiredChecks: ['test'], conditionalChecks: ['docs'], autoMerge: { allow: false } } }));
  assert.equal(await check(), '', 'silent with auto-merge not allowed');
});

test('check warns when review.productFeedback.allWidths is set and review.visual lists no viewports', async (t) => {
  const dir = exampleRepo(t);
  const config = (review) => writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, ...(review && { review }) }));
  const visual = { platform: 'web', targets: [{ files: ['src/app/**'], routes: ['/'] }], viewports: [390, 1024, 1440] };
  const allWidths = { files: ['src/app/**'] };
  const check = async () => {
    const { status, stderr } = await run(['check'], dir);
    assert.equal(status, 0, stderr);
    return stderr;
  };

  config({ productFeedback: { allWidths } });
  assert.equal(await check(), 'warning: review.productFeedback.allWidths is set, but review.visual lists no viewports, so it has no effect\n');
  config({ productFeedback: { allWidths }, visual });
  assert.equal(await check(), '', 'silent with review.visual set');
  config({ productFeedback: { allWidths: null } });
  assert.equal(await check(), '', 'silent with the key null');
  config(null);
  assert.equal(await check(), '', 'silent with the key absent');

  // A review.visual with an error reads as unset, and its own error already says what to fix.
  config({ productFeedback: { allWidths }, visual: { ...visual, viewports: [] } });
  const broken = await run(['check'], dir);
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /review\.visual\.viewports/u);
  assert.doesNotMatch(broken.stderr, /allWidths/u, 'no warning on a config with errors');
});

test('the screen warning escapes control characters in the file it names, so a file name cannot forge a line', async (t) => {
  const dir = exampleRepo(t);
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, github: { requiredChecks: ['test'], conditionalChecks: ['docs'], autoMerge: { allow: true } } }));
  // A line break that would start a forged diagnostic, an ESC and a one-byte CSI that would drive the terminal, and a
  // Unicode line separator.
  const name = 'page\nerror: forged \u001b[31mred\u009b0m\u2028.tsx';
  mkdirSync(path.join(dir, 'src'));
  writeFileSync(path.join(dir, 'src', name), '');
  execFileSync('git', ['-C', dir, 'add', '--', `src/${name}`]);
  const { status, stderr } = await run(['check'], dir);
  assert.equal(status, 0, stderr);
  assert.equal(stderr, `warning: github.autoMerge.allow is true and review.visual is unset, so auto-merge can ship screen changes no capture checked (1 tracked screen file, such as "src/page\\nerror: forged \\u001b[31mred\\u009b0m\\u2028.tsx"): set review.visual.targets to the routes and files of the project's screens\n`);
  assert.doesNotMatch(stderr, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/u, 'no raw control character reaches the terminal');
  assert.equal(stderr.split('\n').length, 2, 'one warning line');
});

test('the screen warning leaves out a native-only React Native app, whose screens no web capture reaches', async (t) => {
  const dir = exampleRepo(t);
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, github: { requiredChecks: ['test'], conditionalChecks: ['docs'], autoMerge: { allow: true } } }));
  mkdirSync(path.join(dir, 'src/screens'), { recursive: true });
  writeFileSync(path.join(dir, 'src/screens/Home.tsx'), '');
  execFileSync('git', ['-C', dir, 'add', 'src/screens/Home.tsx']);
  const pkg = (dependencies) => writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'app', dependencies }));
  const check = async () => {
    const { status, stderr } = await run(['check'], dir);
    assert.equal(status, 0, stderr);
    return stderr;
  };

  pkg({ react: '19.0.0', 'react-native': '0.80.0' });
  assert.equal(await check(), '', 'react-native without react-dom: its .tsx screens are native');
  pkg({ react: '19.0.0', 'react-native': '0.80.0', 'react-dom': '19.0.0' });
  assert.match(await check(), /^warning: github\.autoMerge\.allow is true and review\.visual is unset, .*"src\/screens\/Home\.tsx"/u, 'with react-dom it renders for the web too');
  pkg({ react: '19.0.0', 'react-native': '0.80.0' });
  writeFileSync(path.join(dir, 'src/screens/index.html'), '');
  execFileSync('git', ['-C', dir, 'add', 'src/screens/index.html']);
  assert.match(await check(), /"src\/screens\/index\.html"/u, 'an .html file still counts in a native app');
});

test('each screen file asks its nearest package.json whether it is native, so a web workspace under a native root warns', async (t) => {
  const dir = exampleRepo(t);
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, github: { requiredChecks: ['test'], conditionalChecks: ['docs'], autoMerge: { allow: true } } }));
  const write = (file, text = '') => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
    execFileSync('git', ['-C', dir, 'add', file]);
  };
  const deps = (dependencies) => JSON.stringify({ name: 'pkg', dependencies });
  const check = async () => {
    const { status, stderr } = await run(['check'], dir);
    assert.equal(status, 0, stderr);
    return stderr;
  };
  const warns = (file) => new RegExp(`^warning: github\\.autoMerge\\.allow is true and review\\.visual is unset, so auto-merge can ship screen changes no capture checked \\(1 tracked screen file, such as "${file.replaceAll('/', '\\/').replaceAll('.', '\\.')}"\\)`, 'u');

  write('package.json', deps({ 'react-native': '0.80.0' }));
  write('apps/mobile/src/Home.tsx');
  assert.equal(await check(), '', 'a file under the native root, with no manifest of its own, is native');
  write('packages/web/package.json', deps({ react: '19.0.0', 'react-dom': '19.0.0' }));
  write('packages/web/src/App.tsx');
  assert.match(await check(), warns('packages/web/src/App.tsx'), 'the web workspace has its own react-dom');

  writeFileSync(path.join(dir, 'packages/web/package.json'), '{ not json');
  assert.match(await check(), warns('packages/web/src/App.tsx'), 'a manifest that does not parse keeps the warning');
  rmSync(path.join(dir, 'packages/web/package.json'));
  symlinkSync(path.join(dir, 'packages/web/gone.json'), path.join(dir, 'packages/web/package.json'));
  assert.match(await check(), warns('packages/web/src/App.tsx'), 'a manifest that is a broken link keeps the warning, not the native root above it');
  rmSync(path.join(dir, 'packages/web/package.json'));
  writeFileSync(path.join(dir, 'packages/web/package.json'), deps({ 'react-native': '0.80.0' }));
  assert.equal(await check(), '', 'a native workspace is native');
  writeFileSync(path.join(dir, 'package.json'), deps({ react: '19.0.0' }));
  writeFileSync(path.join(dir, 'packages/web/package.json'), deps({ 'react-native': '0.80.0', 'react-dom': '19.0.0' }));
  assert.match(await check(), /"apps\/mobile\/src\/Home\.tsx"/u, 'a file whose nearest manifest has no react-native counts');
});

test('a native-only project depends on react-native and not on react-dom', () => {
  assert.equal(isNativeOnly({ dependencies: { 'react-native': '1' } }), true);
  assert.equal(isNativeOnly({ devDependencies: { 'react-native': '1' } }), true);
  assert.equal(isNativeOnly({ dependencies: { 'react-native': '1' }, devDependencies: { 'react-dom': '1' } }), false);
  assert.equal(isNativeOnly({ dependencies: { react: '1', 'react-dom': '1' } }), false);
  assert.equal(isNativeOnly({ dependencies: 'react-native' }), false);
  assert.equal(isNativeOnly(null), false);
});

test('a screen file is a .tsx, .jsx, .vue, .svelte, or .html file outside docs, examples, tests, and dot folders', () => {
  for (const file of ['index.html', 'src/App.jsx', 'app/routes/home.svelte', 'web/src/pages/Floor.vue', 'src/app/staff/page.tsx']) assert.equal(isScreenFile(file), true, file);
  for (const file of ['src/app/page.ts', 'docs/index.html', 'packages/ui/docs/a.html', 'examples/demo/App.tsx', 'node_modules/x/a.jsx', 'test/a.tsx', 'src/__tests__/a.tsx', 'e2e/a.html', '.github/a.html', 'src/Button.stories.tsx', 'src/Button.spec.jsx', 'src/Button.test.tsx']) assert.equal(isScreenFile(file), false, file);
});

test('check fails on an index whose dir does not exist, apart from one outside the project', async (t) => {
  const dir = exampleRepo(t);
  const file = path.join(dir, '.aidrian/knowledge/product.json');
  writeFileSync(file, readFileSync(file, 'utf8').replace('"dir": "docs/knowledge/product"', '"dir": "docs/gone"'));
  const { status, stderr } = await run(['check'], dir);
  assert.deepEqual([status, stderr], [1, `.aidrian/knowledge/product.json: "dir": "docs/gone" does not exist (relative to ${dir})\n`]);
});

test('check reports an index it could not read, and calls no pin of that index a doc that is gone', async (t) => {
  const dir = exampleRepo(t);
  // The largest tagged doc, so it alone is over the budget below, pinned at its size: nothing but the unread index
  // can decide either run.
  const doc = 'docs/knowledge/engineering/branches-and-reviews.md';
  const bytes = statSync(path.join(dir, doc)).size;
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, knowledge: { budgets: { taggedDocBytes: bytes - 1, enforce: 'fail', baseline: { [doc]: bytes } } } }));
  assert.deepEqual([(await run(['check'], dir)).status, errorLines((await run(['check'], dir)).stderr)], [0, []], 'the pinned doc passes while its index loads');
  writeFileSync(path.join(dir, '.aidrian/knowledge/engineering.json'), '{ not json');
  const unread = await run(['check'], dir);
  assert.equal(unread.status, 1);
  assert.match(errorLines(unread.stderr).join('\n'), /^\.aidrian\/knowledge\/engineering\.json: /mu, 'it names the read that failed');
  assert.doesNotMatch(unread.stderr, /drop the pin|not an indexed doc/u, 'the pinned doc of an unread index is not reported as gone');
});

test('check fails on an index whose dir is not a folder inside the project', async (t) => {
  const dir = exampleRepo(t);
  const file = path.join(dir, '.aidrian/knowledge/product.json');
  writeFileSync(file, readFileSync(file, 'utf8').replace('"dir": "docs/knowledge/product"', '"dir": "../product"'));
  const { status, stderr } = await run(['check'], dir);
  assert.deepEqual([status, stderr], [1, '.aidrian/knowledge/product.json: "dir" must be a folder inside the project\n']);
});

test('a project whose .aidrian.json names another folder sets up and checks that folder', async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-check-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', dir]);
  writeFileSync(path.join(dir, '.aidrian.json'), JSON.stringify({ dir: 'harness' }));
  const init = await run(['init'], dir);
  assert.equal(init.status, 0, init.stderr);
  assert.match(init.stdout, /^wrote harness\/config\.json\nadded to \.gitignore: \.aidrian\.local\.json, \.worktrees\/\n/);
  assert.equal(existsSync(path.join(dir, '.aidrian')), false);
  assert.deepEqual([ok((await run(['check'], dir)).stdout), (await run(['check'], dir)).status], ['ok: harness (0 buckets, 0 docs)', 0]);

  writeFileSync(path.join(dir, '.aidrian.json'), JSON.stringify({ dir: '../harness' }));
  const broken = await run(['init'], dir);
  assert.deepEqual([broken.status, broken.stderr], [1, '.aidrian.json: "dir" must be a relative folder inside the project\n']);
});

test('init writes nothing through a symlink that leaves the project, and follows one that stays inside', async (t) => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-init-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const outside = path.join(base, 'outside');
  mkdirSync(outside);
  writeFileSync(path.join(outside, 'gitignore'), 'keep\n');
  const repo = (name) => {
    const dir = path.join(base, name);
    execFileSync('git', ['init', '-q', dir]);
    return dir;
  };

  // .aidrian.json names a folder that does not exist yet, below a link that leaves the project.
  const named = repo('named');
  symlinkSync(outside, path.join(named, 'link'));
  writeFileSync(path.join(named, '.aidrian.json'), JSON.stringify({ dir: 'link/new' }));
  const viaNamed = await run(['init'], named);
  assert.deepEqual([viaNamed.status, viaNamed.stderr], [1, '.aidrian.json: "dir" must be a relative folder inside the project\n']);

  // The project folder is a link that leaves the project, or a broken one.
  const linked = repo('linked');
  symlinkSync(outside, path.join(linked, '.aidrian'));
  const viaFolder = await run(['init'], linked);
  const refused = (rel, dir) => `${rel}: links outside ${dir}; init wrote nothing\n`;
  assert.deepEqual([viaFolder.status, viaFolder.stderr], [1, refused('.aidrian/knowledge', linked) + refused('.aidrian/config.json', linked)]);
  const broken = repo('broken');
  symlinkSync(path.join(outside, 'gone'), path.join(broken, '.aidrian'));
  assert.equal((await run(['init'], broken)).status, 1);

  // The .gitignore is a link that leaves the repository: init stops before it writes the project folder.
  const ignore = repo('ignore');
  symlinkSync(path.join(outside, 'gitignore'), path.join(ignore, '.gitignore'));
  const viaIgnore = await run(['init'], ignore);
  assert.deepEqual([viaIgnore.status, viaIgnore.stderr], [1, refused('.gitignore', ignore)]);
  assert.equal(existsSync(path.join(ignore, '.aidrian')), false);

  assert.deepEqual(readdirSync(outside), ['gitignore']);
  assert.equal(readFileSync(path.join(outside, 'gitignore'), 'utf8'), 'keep\n');

  const inside = repo('inside');
  mkdirSync(path.join(inside, 'harness'));
  symlinkSync(path.join(inside, 'harness'), path.join(inside, '.aidrian'));
  const followed = await run(['init'], inside);
  assert.equal(followed.status, 0, followed.stderr);
  assert.equal(readFileSync(path.join(inside, 'harness/config.json'), 'utf8'), '{\n  "version": 1\n}\n');
});

test('init sets up an empty repository, a second run changes nothing and says so, and check then passes', async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-init-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', dir]);
  writeFileSync(path.join(dir, '.gitignore'), 'node_modules/');

  // As a process, so the init command stays tested through bin/aidrian's own entry.
  const first = runProcess(['init'], dir);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(
    first.stdout,
    'wrote .aidrian/config.json\nadded to .gitignore: .aidrian.local.json, .worktrees/\n' +
      'next: add a knowledge index with aidrian-knowledge init <folder of docs>, then run aidrian check\n',
  );
  assert.equal(readFileSync(path.join(dir, '.aidrian/config.json'), 'utf8'), '{\n  "version": 1\n}\n');
  assert.deepEqual(readdirSync(path.join(dir, '.aidrian/knowledge')), []);
  assert.equal(readFileSync(path.join(dir, '.gitignore'), 'utf8'), 'node_modules/\n.aidrian.local.json\n.worktrees/\n');

  // Every file outside .git, with its content.
  const files = (folder) =>
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && !path.relative(folder, entry.parentPath).split(path.sep).includes('.git'))
      .map((entry) => [path.relative(folder, path.join(entry.parentPath, entry.name)), readFileSync(path.join(entry.parentPath, entry.name), 'utf8')])
      .sort();
  const before = files(dir);
  const second = await run(['init'], dir);
  assert.deepEqual([second.status, second.stdout], [0, 'nothing to do: .aidrian is set up\n']);
  assert.deepEqual(files(dir), before);
  assert.deepEqual([ok((await run(['check'], dir)).stdout), (await run(['check'], path.join(dir, '.aidrian'))).status], ['ok: .aidrian (0 buckets, 0 docs)', 0]);
});

test('init adds the missing lines to an existing project and keeps its config', async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-init-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', dir]);
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), '{"version": 1, "git": {"defaultBranch": "trunk"}}');
  const { status, stdout } = await run(['init'], dir);
  assert.equal(status, 0);
  assert.equal(stdout.split('\n')[0], 'added to .gitignore: .aidrian.local.json, .worktrees/');
  assert.equal(readFileSync(path.join(dir, '.aidrian/config.json'), 'utf8'), '{"version": 1, "git": {"defaultBranch": "trunk"}}');
});

// The tree in docs/project-folder.md is the folder contract: every committed entry exists in the example consumer, every
// git-ignored entry is ignored there and is a line `aidrian init` writes, and every file in the example's folder is in it.
test('the example consumer and aidrian init match the tree in docs/project-folder.md', async (t) => {
  const entries = docTree();
  assert.ok(entries.length >= 4, 'the tree block lists the folder');

  const committed = entries.filter((entry) => entry.kind === 'committed');
  const ignored = entries.filter((entry) => entry.kind === 'git-ignored').map((entry) => entry.path);
  const pattern = (entry) => new RegExp(`^${entry.path.replace(/[.]/g, '\\.').replace('<bucket-id>', '[a-z0-9][a-z0-9-]*')}$`);
  const exampleFiles = readdirSync(path.join(EXAMPLE, '.aidrian'), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(EXAMPLE, path.join(entry.parentPath, entry.name)).replaceAll(path.sep, '/'));

  for (const entry of committed) {
    if (!entry.optional) assert.ok(exampleFiles.some((file) => pattern(entry).test(file)), `${entry.path} is in the example`);
  }
  for (const file of exampleFiles) assert.ok(committed.some((entry) => pattern(entry).test(file)), `${file} is in the tree`);
  for (const entry of ignored) assert.equal(isIgnored(EXAMPLE, entry), true, `${entry} is ignored in the example`);

  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-tree-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', dir]);
  assert.equal((await run(['init'], dir)).status, 0);
  assert.deepEqual(readFileSync(path.join(dir, '.gitignore'), 'utf8').trim().split('\n').sort(), [...ignored].sort());
});

// Each line of the tree block: { path, kind, optional }. A folder line without a note is the parent of the lines below it.
function docTree() {
  const doc = readFileSync(path.join(ROOT, 'docs/project-folder.md'), 'utf8');
  const block = /## Structure\n\n```text\n([\s\S]*?)\n```/.exec(doc)[1];
  const entries = [];
  let parent = '';
  for (const line of block.split('\n')) {
    const [, branch, name, note] = /^([├└]── )?(\S+)\s*(.*)$/.exec(line);
    const kind = /\((optional, )?(committed|git-ignored)\)$/.exec(note);
    if (!branch) parent = kind ? '' : name;
    if (kind) entries.push({ path: `${branch ? parent : ''}${name}`, kind: kind[2], optional: Boolean(kind[1]) });
  }
  return entries;
}
