import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { auditNudge, DECISION_NEEDS, decisionProblem, DECISIONS, readTriage, recordDecision, today } from '../plugins/aidrian/lib/audits.mjs';
import { checkHandOver, FEEDBACK_DROP, FEEDBACK_RECEIPT, handOverId } from '../plugins/aidrian/lib/feedback-handover.mjs';
import { heldFolders, itemState } from '../plugins/aidrian/lib/feedback-record.mjs';
import { createGithubForge } from '../plugins/aidrian/lib/forges/github.mjs';
import { accessTerms, deriveKind, HANDOVER_WAIT, HUMAN_ACTIONS, issueRefusal, neutralized, recordHandedRead, refusalContext, refusedKind, runProductFeedback } from '../plugins/aidrian/lib/pr-product-feedback.mjs';
import { ATTEMPT_ENV } from '../plugins/aidrian/lib/project-registries.mjs';
import { check as readyCheck } from '../plugins/aidrian/lib/rules/github/ready-hold.mjs';
import { configPathIn, projectAt, stateRoot, strictConfigPathIn } from '../plugins/aidrian/lib/project.mjs';
import { personalWords } from '../plugins/aidrian/lib/names.mjs';
import { check } from '../plugins/aidrian/lib/rules/product-feedback-answer.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';

const AIDRIAN = path.resolve(import.meta.dirname, '../plugins/aidrian/bin/aidrian');
const HEAD = 'a'.repeat(40);
const LATER = 'b'.repeat(40);
const URL7 = 'https://github.com/acme/notes/pull/7';
const REMOTES = () => ['github.com/acme/notes'];
const ON = { auto: true, files: ['src/ui/**'] };
const REPORT = 'floor-manager-2026-11-03.md';
const NEXT = 'floor-manager-2026-11-04.md';
const configText = (feedback = ON) => JSON.stringify({ version: 1, state: { dir: 'state' }, review: { productFeedback: feedback } });
const MAIN_FILE = 'acme/notes@main:.aidrian/config.json';
const BASE_FILE = 'acme/notes@release:.aidrian/config.json';
const ON_RELEASE = { view: { baseRefName: 'release' } };

// A temporary git repository (never a real one, and no GIT_DIR) whose working copy commits `config`, with its state
// folder inside it. `local` writes the main checkout's `.aidrian.local.json`; `below` puts the project in a subfolder.
function repo(t, { config = configText(), local = null, below = '' } = {}) {
  const top = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-feedback-')));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const dir = path.join(top, below);
  const git = (...args) => execFileSync('git', args, { cwd: top, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'git@github.com:acme/notes.git');
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  writeFileSync(path.join(dir, '.aidrian/config.json'), config);
  writeFileSync(path.join(top, '.gitignore'), '.aidrian.local.json\nstate/\n');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'config');
  if (local !== null) writeFileSync(path.join(dir, '.aidrian.local.json'), typeof local === 'string' ? local : JSON.stringify(local));
  const state = path.join(top, 'state');
  const audits = path.join(state, 'audits');
  mkdirSync(audits, { recursive: true });
  mkdirSync(path.join(state, 'tmp'));
  return { top, dir, git, state, audits, file: path.join(state, 'product-feedback/acme/notes/pr-7/record.json') };
}

// The gh seam: the pull request, its base and default branch, the config each commits, its comments, and the writes.
function fakeGh({ view = {}, pull = {}, files = { [MAIN_FILE]: configText() }, comments = [], single = {}, singleFails = false, user = 'adrian', failWrite = false, noId = false, onWrite = () => {} } = {}) {
  const calls = [];
  const writes = [];
  const gh = (args) => {
    calls.push(args);
    if (args[0] === 'pr' && args[1] === 'view') {
      return JSON.stringify({ number: 7, headRefOid: HEAD, baseRefName: 'main', author: { login: 'adrian' }, url: URL7, files: [{ path: 'src/ui/page.js', changeType: 'MODIFIED' }], changedFiles: 1, reviewDecision: '', latestReviews: [], isCrossRepository: false, ...view });
    }
    const route = args[3] ?? '';
    if (args[0] === 'api' && args.includes('--method')) {
      if (failWrite) throw Object.assign(new Error('gh failed'), { stderr: 'gh: HTTP 500\n' });
      onWrite();
      const body = args.find((each) => each.startsWith('body=')).slice('body='.length);
      writes.push({ method: args[args.indexOf('--method') + 1], route, body });
      return JSON.stringify(noId ? {} : { id: route.endsWith('/comments') ? 901 : Number(route.split('/').at(-1)) });
    }
    if (args[0] === 'api' && route === 'user') return JSON.stringify({ login: user });
    if (args[0] === 'api' && route === 'repos/acme/notes') return JSON.stringify({ default_branch: 'main' });
    if (args[0] === 'api' && route === 'repos/acme/notes/pulls/7') {
      if (pull === null) throw Object.assign(new Error('gh failed'), { stderr: 'gh: HTTP 502\n' });
      return JSON.stringify({ author_association: 'MEMBER', base: { repo: { fork: false } }, ...pull });
    }
    if (args[0] === 'api' && route.endsWith('/issues/7/comments')) return JSON.stringify([comments]);
    const one = /\/issues\/comments\/(\d+)$/u.exec(route);
    if (args[0] === 'api' && one) {
      if (singleFails) throw Object.assign(new Error('gh failed'), { stderr: 'gh: HTTP 502\n' });
      if (!single[one[1]]) throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)\n' });
      return JSON.stringify(single[one[1]]);
    }
    const match = /^repos\/([^/]+\/[^/]+)\/contents\/(.+)\?ref=refs%2Fheads%2F([^&]+)$/u.exec(route);
    if (args[0] === 'api' && match) {
      const key = `${match[1]}@${decodeURIComponent(match[3])}:${match[2].split('/').map(decodeURIComponent).join('/')}`;
      if (!Object.hasOwn(files, key)) throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)\n' });
      return JSON.stringify({ type: 'file', encoding: 'base64', content: Buffer.from(files[key]).toString('base64') });
    }
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  return { gh, calls, writes };
}

// Runs the command: { code, out, err, gh }.
function run(t, r, argv, options = {}, seams = {}) {
  const out = [];
  const err = [];
  t.mock.method(console, 'log', (line) => out.push(line));
  t.mock.method(console, 'error', (line) => err.push(line));
  const fake = fakeGh(options);
  const { gh = fake.gh, ...rest } = seams;
  const forge = createGithubForge({ cwd: r.dir, run: (args) => gh(args) });
  const code = runProductFeedback(argv, projectAt(r.dir), { forge, remotes: REMOTES, access: () => [], ...rest });
  t.mock.restoreAll();
  return { code, out, err, calls: fake.calls, writes: fake.writes };
}
const status = (t, r, options, seams) => {
  const result = run(t, r, ['status', '7', '--json'], options, seams);
  return { ...result, json: result.out.length ? JSON.parse(result.out.join('\n')) : null };
};

const finding = (id, title, overrides = {}) => ({
  id, title, severity: 'friction', label: 'observed', evidence_level: 'seen', personas: ['floor-manager'], tasks: ['Move a booking'], owner: 'ux-specialist', owner_description: 'how the product flows', needs_trace: false, evidence: [], cited: ['the screen'], ...overrides,
});
function sidecar(r, report, findings, overrides = {}) {
  const value = { version: 1, report, personas: ['floor-manager'], date: report.slice(-13, -3), supersedes: null, pr: 'acme/notes#7', head: HEAD, findings, not_reached: [], doc_gaps: [], carried_forward: [], not_rechecked: [], ...overrides };
  writeFileSync(path.join(r.audits, report), `# Persona audit\n${findings.map((each) => `### ${each.severity}: ${each.title}\n`).join('')}`);
  writeFileSync(path.join(r.audits, report.replace(/\.md$/u, '.json')), JSON.stringify(value));
  return value;
}
const itemsFile = (r, items, name = 'items.json') => {
  const file = path.join(r.dir, name);
  writeFileSync(file, JSON.stringify(items));
  return file;
};
const bodyAt = (r, text) => {
  const file = path.join(r.state, 'tmp/body.md');
  writeFileSync(file, text);
  return file;
};
const key = (report, id) => `${report}#${id}`;
const recordOf = (r) => JSON.parse(readFileSync(r.file, 'utf8'));
const rewrite = (r, edit) => {
  const value = recordOf(r);
  edit(value);
  writeFileSync(r.file, JSON.stringify(value));
};
const NONE_FOUND = ['record', '7', '--none-found', '--read-by', 'product-manager'];
// A record for one persona report whose findings are `findings`, written through the command.
function recorded(t, r, findings, { report = REPORT, extra = [], options = {} } = {}) {
  sidecar(r, report, findings);
  const items = itemsFile(r, [...findings.map((each) => ({ audit_key: key(report, each.id) })), ...extra]);
  const result = run(t, r, ['record', '7', '--report', report, '--items', items], options);
  assert.equal(result.code, 0, result.err.join('\n'));
  return recordOf(r);
}
const decide = (r, report, id, entry) => recordDecision(r.audits, [{ report, id }], { date: '2026-11-03', ...entry });

test('status is clear with each reason, and exit 0', (t) => {
  const r = repo(t);
  const clear = (options, seams) => {
    const result = status(t, r, options, seams);
    assert.equal(result.code, 0, result.err.join('\n'));
    assert.equal(result.json.state, 'clear');
    return result.json.reason;
  };
  assert.equal(clear({ files: { [MAIN_FILE]: configText({ auto: false }) } }), 'off');
  assert.equal(clear({ files: {} }), 'off', 'a default branch with no config');
  assert.equal(clear({ view: { files: [{ path: 'docs/notes.md', changeType: 'MODIFIED' }] } }), 'not_user_facing');
  recorded(t, r, []);
  assert.equal(clear(), 'nothing_open');
  assert.equal(clear({ files: { [MAIN_FILE]: configText({ auto: true }) } }), 'no_file_lists', 'auto with neither list reads as clear');
});

test('record in a moved state folder notes that folder under the state root, for the rules that cannot read a call\'s project', (t) => {
  const r = repo(t);
  recorded(t, r, [finding('F1', 'The save button hides')]);
  assert.ok(heldFolders(stateRoot()).includes(r.state), `${r.state} is noted`);
  const notes = path.join(stateRoot(), 'feedback-folders');
  // A record made before notes existed is noted by the next writing command, a persona answer included.
  rmSync(notes, { recursive: true, force: true });
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'fix-now']).code, 0);
  assert.ok(heldFolders(stateRoot()).includes(r.state), 'answer notes the folder');
  t.after(() => rmSync(notes, { recursive: true, force: true }));
  // post notes before the forge and not again after: a notes folder that breaks while the comment is out still records it.
  const broken = () => {
    rmSync(notes, { recursive: true, force: true });
    writeFileSync(notes, '');
  };
  const kept = run(t, r, ['post', '7', '--body-file', bodyAt(r, 'Plain words.')], { onWrite: broken });
  assert.equal(kept.code, 0, kept.err.join('\n'));
  assert.equal(recordOf(r).comment_id, 901, 'the comment id is recorded');
  // Now the notes folder cannot be written: post stops before the forge, so no comment goes out with the record unchanged.
  const blocked = run(t, r, ['post', '7', '--body-file', bodyAt(r, 'Plain words.')]);
  assert.equal(blocked.code, 3);
  assert.deepEqual(blocked.writes, []);
});

test('status owes not run, unanswered, and not re-checked with exit 2; the JSON lists ids and each command', (t) => {
  const r = repo(t);
  const notRun = status(t, r);
  assert.deepEqual([notRun.code, notRun.json.state, notRun.json.reason], [2, 'owed', 'not_run']);
  recorded(t, r, [finding('F1', 'The save button hides')]);
  const open = status(t, r);
  assert.deepEqual([open.code, open.json.reason], [2, 'unanswered']);
  assert.deepEqual(open.json.owed.map(({ id, state }) => [id, state]), [['PF1', 'unanswered']]);
  assert.match(open.json.owed[0].command, /^aidrian pr product-feedback answer 7 PF1 /u);
  const human = run(t, r, ['status', '7']);
  assert.match(human.out.join('\n'), /The save button hides/u, 'what a person reads names the item by its title');
  assert.equal(human.code, 2);
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'fix-now']).code, 0);
  const notRechecked = status(t, r);
  assert.deepEqual([notRechecked.code, notRechecked.json.reason, notRechecked.json.owed[0].state], [2, 'not_rechecked', 'not_rechecked']);
  assert.equal(notRechecked.json.owed[0].command, 'aidrian pr product-feedback recheck 7 PF1 <outcome>');
  assert.deepEqual(notRechecked.json.owed[0].outcomes, ['confirmed', 'reopened']);
});

test('status exits 3 on an error: a gh failure, an unparsable record, an unreadable triage record', (t) => {
  const r = repo(t);
  assert.equal(status(t, r, {}, { gh: () => { throw new Error('gh down'); } }).code, 3);
  assert.equal(run(t, r, ['status']).code, 3, 'no pull request named');
  assert.equal(run(t, r, ['status', 'ftp://x/y']).code, 3, 'a bad argument');
  recorded(t, r, [finding('F1', 'A finding here')]);
  writeFileSync(path.join(r.audits, 'triage.json'), '{');
  assert.equal(status(t, r).code, 3, 'a triage record it cannot read');
  writeFileSync(path.join(r.audits, 'triage.json'), '{"version":1,"reports":{}}');
  const saved = readFileSync(r.file, 'utf8');
  writeFileSync(r.file, '{ not json');
  const broken = status(t, r);
  assert.equal(broken.code, 3);
  assert.match(broken.err.join('\n'), /invalid JSON/u);
  writeFileSync(r.file, JSON.stringify({ ...JSON.parse(saved), items: 'none' }));
  assert.equal(status(t, r).code, 3, 'a record whose items are no list');
});

test('a record whose repo, pr, or version does not match reads as not run', (t) => {
  const r = repo(t);
  recorded(t, r, []);
  const clean = recordOf(r);
  for (const change of [{ repo: 'acme/other' }, { pr: 8 }, { version: 99 }]) {
    writeFileSync(r.file, JSON.stringify({ ...clean, ...change }));
    const result = status(t, r);
    assert.deepEqual([result.code, result.json.reason], [2, 'not_run'], JSON.stringify(change));
  }
  writeFileSync(r.file, JSON.stringify(['a list']));
  assert.deepEqual([status(t, r).code, status(t, r).json.reason], [2, 'not_run']);
});

test('a bare record is refused and names the read to run; only a named read or a report stands behind an empty record', (t) => {
  const r = repo(t);
  const notRecorded = (args, pattern) => {
    const result = run(t, r, args);
    assert.equal(result.code, 3, args.join(' '));
    assert.match(result.err.join('\n'), pattern);
    assert.ok(!existsSync(r.file), 'nothing is written');
    assert.deepEqual([status(t, r).code, status(t, r).json.reason], [2, 'not_run']);
  };
  const bare = /persona-audit skill.*product-manager read/u;
  notRecorded(['record', '7'], bare);
  notRecorded(['record', '7', '--items', itemsFile(r, [])], bare);
  notRecorded(['record', '7', '--none-found'], /--read-by product-manager/u);
  notRecorded(['record', '7', '--none-found', '--read-by', 'someone'], /--read-by product-manager/u);
  notRecorded(['record', '7', '--read-by', 'product-manager'], /--none-found/u);
  notRecorded([...NONE_FOUND, '--items', itemsFile(r, [{ source: 'product-manager', title: 'Who may cancel', kind: 'choice' }])], /takes no --report/u);
  assert.ok(!/record 7/u.test(status(t, r).json.why), 'the hint never names a bare record');
  // An empty record that says nothing of a run reads as not run, as one written by hand would.
  mkdirSync(path.dirname(r.file), { recursive: true });
  writeFileSync(r.file, JSON.stringify({ version: 1, pr: 7, repo: 'acme/notes', head: HEAD, report: null, comment_id: null, items: [] }));
  assert.deepEqual([status(t, r).code, status(t, r).json.reason], [2, 'not_run']);
  // The read that names itself is stored.
  assert.equal(run(t, r, NONE_FOUND).code, 0);
  assert.deepEqual([recordOf(r).report, recordOf(r).read_by, recordOf(r).items], [null, 'product-manager', []]);
  assert.deepEqual([status(t, r).code, status(t, r).json.reason], [0, 'nothing_open']);
  // A report with no findings counts.
  const walked = repo(t);
  recorded(t, walked, []);
  assert.deepEqual([status(t, walked).code, status(t, walked).json.reason], [0, 'nothing_open']);
});

test('status reads auto, files, and targets from the default branch and the base only, and a branch changes none of them', (t) => {
  // The working copy turns the feature off and narrows the lists: it changes nothing.
  const r = repo(t, { config: configText({ auto: false, files: ['nothing/**'] }) });
  assert.equal(status(t, r).json.reason, 'not_run', 'the working copy cannot lower the team\'s value');
  // Auto is on when either branch says true.
  const mainOff = configText({ auto: false });
  const baseOn = configText({ auto: true, files: ['src/ui/**'] });
  assert.equal(status(t, r, { ...ON_RELEASE, files: { [MAIN_FILE]: mainOff, [BASE_FILE]: baseOn } }).json.reason, 'not_run', 'the base says true');
  assert.equal(status(t, r, { ...ON_RELEASE, files: { [MAIN_FILE]: baseOn, [BASE_FILE]: mainOff } }).json.reason, 'not_run', 'the default branch says true');
  assert.equal(status(t, r, { ...ON_RELEASE, files: { [MAIN_FILE]: mainOff, [BASE_FILE]: mainOff } }).json.reason, 'off');
  // The file lists are the union.
  const onlyDocs = configText({ auto: true, files: ['docs/**'] });
  assert.equal(status(t, r, { ...ON_RELEASE, files: { [MAIN_FILE]: onlyDocs, [BASE_FILE]: baseOn } }).json.reason, 'not_run');
  assert.equal(status(t, r, { files: { [MAIN_FILE]: onlyDocs } }).json.reason, 'not_user_facing');
  // And the working copy cannot raise it either.
  const raises = repo(t, { config: configText({ auto: true, files: ['src/**'] }) });
  assert.equal(status(t, raises, { files: { [MAIN_FILE]: mainOff } }).json.reason, 'off');
});

test('each branch gives its feedback file list, else its visual targets, and the lists are their union, either way round', (t) => {
  const r = repo(t);
  const visual = { platform: 'web', viewports: [1024], targets: [{ files: ['src/ui/**'], routes: ['/'] }] };
  const text = (feedback, withVisual = true) => JSON.stringify({ version: 1, state: { dir: 'state' }, review: { productFeedback: feedback, ...(withVisual ? { visual } : {}) } });
  const reason = (onMain, onBase) => status(t, r, { ...ON_RELEASE, files: { [MAIN_FILE]: onMain, [BASE_FILE]: onBase } }).json.reason;
  assert.equal(status(t, r, { files: { [MAIN_FILE]: text({ auto: true }) } }).json.reason, 'not_run', 'the visual targets match');
  assert.equal(status(t, r, { files: { [MAIN_FILE]: text({ auto: true, files: ['docs/**'] }) } }).json.reason, 'not_user_facing', 'on one branch, its feedback list wins');
  const docs = text({ auto: true, files: ['docs/**'] }, false);
  const targets = text({ auto: true });
  assert.equal(reason(docs, targets), 'not_run', 'a base with targets adds them to a default branch with files');
  assert.equal(reason(targets, docs), 'not_run', 'a default branch with targets adds them to a base with files');
  assert.equal(reason(docs, docs), 'not_user_facing');
});

test('a project below the repository root reads its branch config at its own folder, and matches files from its root', (t) => {
  const r = repo(t, { below: 'app' });
  const files = { 'acme/notes@main:app/.aidrian/config.json': configText() };
  const reason = (changed) => status(t, r, { files, view: { files: [{ path: changed, changeType: 'MODIFIED' }] } }).json.reason;
  assert.equal(reason('app/src/ui/page.js'), 'not_run', 'a user-facing file of this project');
  assert.equal(reason('src/ui/page.js'), 'not_user_facing', 'the same path outside the project');
});

test('status exits 3 when a branch\'s config is there but cannot be read as the team meant it, on the default branch and the base', (t) => {
  const r = repo(t);
  const broken = [
    ['{ not json', /invalid JSON/u],
    ['["a list"]', /JSON object/u],
    [JSON.stringify({ version: 99 }), /version/u],
    [JSON.stringify({ review: {} }), /version/u],
    [JSON.stringify({ version: 1, review: 'x' }), /"review"/u],
    [JSON.stringify({ version: 1, review: { productFeedback: { auto: 'yes' } } }), /review\.productFeedback\.auto/u],
    [JSON.stringify({ version: 1, review: { productFeedback: { files: 3 } } }), /review\.productFeedback\.files/u],
    [JSON.stringify({ version: 1, review: { productFeedback: { stray: true } } }), /review\.productFeedback\.stray/u],
    [JSON.stringify({ version: 1, review: { productFeedback: 'on' } }), /"review\.productFeedback"/u],
  ];
  for (const [text, pattern] of broken) {
    const onMain = status(t, r, { files: { [MAIN_FILE]: text } });
    assert.equal(onMain.code, 3, text);
    assert.match(onMain.err.join('\n'), pattern, text);
    assert.match(onMain.err.join('\n'), /on main/u, 'it names the branch');
    const onBase = status(t, r, { ...ON_RELEASE, files: { [MAIN_FILE]: configText(), [BASE_FILE]: text } });
    assert.equal(onBase.code, 3, text);
    assert.match(onBase.err.join('\n'), /on release/u);
  }
  // A 404 stays no config.
  assert.equal(status(t, r, { files: {} }).json.reason, 'off');
  assert.equal(status(t, r, { ...ON_RELEASE, files: { [MAIN_FILE]: configText() } }).json.reason, 'not_run');
  // An error elsewhere in the file leaves this group readable, and auto with no list stays clear.
  assert.equal(status(t, r, { files: { [MAIN_FILE]: JSON.stringify({ version: 1, state: { dir: 'state' }, stray: 1, review: { productFeedback: ON } }) } }).json.reason, 'not_run');
  assert.equal(status(t, r, { files: { [MAIN_FILE]: configText({ auto: true }) } }).json.reason, 'no_file_lists');
});

test('a file list no read makes whole, or one with no change type, counts as user-facing, and a rename counts by both its paths', (t) => {
  const r = repo(t);
  const docs = [{ path: 'docs/a.md', changeType: 'MODIFIED' }];
  assert.equal(status(t, r, { view: { files: docs } }).json.reason, 'not_user_facing');
  assert.equal(status(t, r, { view: { files: docs, changedFiles: 2 } }).json.reason, 'not_run', 'gh listed fewer than it changed');
  assert.equal(status(t, r, { view: { files: [{ path: 'docs/a.md', changeType: 'RENAMED' }] } }).json.reason, 'not_run', 'a rename with no base commit to compare hides the path it replaced');
  assert.equal(status(t, r, { view: { files: [{ path: 'docs/a.md' }] } }).json.reason, 'not_run', 'no change type may hide one too');
  const BASE = 'c'.repeat(40);
  const live = { head: { sha: HEAD }, base: { ref: 'main', sha: BASE, repo: { fork: false } } };
  // gh's view lists the rename by its new path alone; the comparison of its two commits names the old one.
  const renamed = (to, from, { compare = () => [{ filename: to, status: 'renamed', previous_filename: from }], changedFiles = 1 } = {}) => {
    const options = { view: { baseRefOid: BASE, files: [{ path: to, changeType: 'RENAMED' }], changedFiles }, pull: live };
    const fake = fakeGh(options);
    const gh = (args) => (args[0] === 'api' && args[3] === `repos/acme/notes/compare/${BASE}...${HEAD}?per_page=1` ? JSON.stringify({ files: compare() }) : fake.gh(args));
    return status(t, r, options, { gh }).json.reason;
  };
  assert.equal(renamed('docs/b.md', 'docs/a.md'), 'not_user_facing', 'a whole rename of no listed path clears');
  assert.equal(renamed('src/ui/page.js', 'docs/a.md'), 'not_run', 'a rename into a listed path owes');
  assert.equal(renamed('docs/a.md', 'src/ui/page.js'), 'not_run', 'a rename out of a listed path owes');
  assert.equal(renamed('docs/b.md', 'docs/a.md', { changedFiles: 2 }), 'not_run', 'a comparison that lists fewer files than changed owes');
  assert.equal(renamed('docs/b.md', 'docs/a.md', { compare: () => { throw new Error('boom'); } }), 'not_run', 'a comparison that cannot be read owes');
  assert.equal(renamed('docs/b.md', 'docs/a.md', { changedFiles: 301 }), 'not_run', 'a list past what GitHub compares owes');
});

test('a working copy state.dir that differs from the default branch\'s exits 2 with that reason', (t) => {
  const r = repo(t, { config: JSON.stringify({ version: 1, state: { dir: 'elsewhere' } }) });
  const result = status(t, r);
  assert.deepEqual([result.code, result.json.reason], [2, 'state_dir']);
  assert.equal(result.json.why, "the working copy's state.dir differs from the default branch's, and the record is read from it");
  assert.equal(status(t, r, { view: { files: [{ path: 'docs/a.md', changeType: 'MODIFIED' }] } }).json.reason, 'not_user_facing', 'nothing is read from the state folder, so nothing is owed');
});

test('a local auto of true or false in the main checkout wins over the branches, and opting out reads opted_out', (t) => {
  const out = repo(t, { local: { review: { productFeedback: { auto: false } } } });
  const optedOut = status(t, out);
  assert.deepEqual([optedOut.code, optedOut.json.reason], [0, 'opted_out']);
  const both = status(t, out, { files: { [MAIN_FILE]: configText({ auto: false }) } });
  assert.equal(both.json.reason, 'off', 'with the team off too, nothing was opted out of');
  const inn = repo(t, { local: { review: { productFeedback: { auto: true } } } });
  const opted = status(t, inn, { files: { [MAIN_FILE]: configText({ auto: false, files: ['src/ui/**'] }) } });
  assert.deepEqual([opted.code, opted.json.reason], [2, 'not_run'], 'one person can opt in');
  const broken = repo(t, { local: '{ nope' });
  assert.equal(status(t, broken).json.reason, 'not_run', 'a broken local file reads as unset: the team\'s value holds');
  const invalid = repo(t, { local: { review: { productFeedback: { auto: 'no' } } } });
  assert.equal(status(t, invalid).json.reason, 'not_run', 'an invalid value reads as unset');
});

test('a record with report null and items reads like any other; a product-manager item keeps the fields of its source', (t) => {
  const r = repo(t);
  const items = itemsFile(r, [{ source: 'product-manager', title: 'Who may cancel a booking', kind: 'choice' }]);
  assert.equal(run(t, r, ['record', '7', '--items', items]).code, 0);
  const owed = status(t, r);
  assert.deepEqual([owed.code, owed.json.reason, owed.json.owed[0].id], [2, 'unanswered', 'PF1']);
  assert.equal(recordOf(r).report, null);
  assert.deepEqual(Object.keys(recordOf(r).items[0]).sort(), ['answer', 'head', 'id', 'kind', 'owner', 'rechecked', 'source', 'title']);
});

test('deriveKind takes the first that fits: the product manager, then polish or an opinion, then the observed', () => {
  assert.equal(deriveKind(finding('F1', 'x', { owner: 'product-manager', severity: 'polish' })), 'choice');
  assert.equal(deriveKind(finding('F1', 'x', { severity: 'polish' })), 'minor');
  assert.equal(deriveKind(finding('F1', 'x', { label: 'opinion' })), 'minor');
  assert.equal(deriveKind(finding('F1', 'x', { severity: 'blocker', evidence_level: 'walked' })), 'defect');
  assert.equal(deriveKind(finding('F1', 'x')), 'defect');
});

test('record writes the fields the contract names, deriving a persona item\'s kind and refusing one the session supplies', (t) => {
  const r = repo(t);
  sidecar(r, REPORT, [finding('F1', 'Hidden save button')]);
  const items = itemsFile(r, [{ audit_key: key(REPORT, 'F1'), kind: 'minor' }]);
  const refused = run(t, r, ['record', '7', '--report', REPORT, '--items', items]);
  assert.equal(refused.code, 3);
  assert.match(refused.err.join('\n'), /kind/u);
  const written = recorded(t, r, [finding('F1', 'Hidden save button')]);
  assert.deepEqual([written.version, written.pr, written.repo, written.head, written.report, written.comment_id], [1, 7, 'acme/notes', HEAD, REPORT, null]);
  assert.deepEqual(Object.keys(written.items[0]).sort(), ['adopted_at', 'audit_key', 'head', 'id', 'kind', 'owner', 'rechecked', 'source', 'title']);
  assert.equal(written.items[0].adopted_at, written.recorded_at, 'an item notes when record adopted its key');
  assert.deepEqual([written.items[0].kind, written.items[0].owner, written.items[0].rechecked, written.items[0].source], ['defect', 'ux-specialist', null, 'persona']);
  assert.ok(!('answer' in written.items[0]), 'a persona item keeps its decision in triage.json');
});

test('record refuses an audit_key the sidecar lacks, a finding left out, another pull request, and a moved head', (t) => {
  const r = repo(t);
  const both = [finding('F1', 'Finding number one'), finding('F2', 'Finding number two')];
  sidecar(r, REPORT, both, { not_reached: [{ id: 'N1', text: 'A line' }] });
  const refuses = (items, pattern, options) => {
    const result = run(t, r, ['record', '7', '--report', REPORT, '--items', itemsFile(r, items)], options);
    assert.equal(result.code, 3, JSON.stringify(items));
    assert.match(result.err.join('\n'), pattern);
    assert.ok(!existsSync(r.file), 'nothing is written');
  };
  const keys = [{ audit_key: key(REPORT, 'F1') }, { audit_key: key(REPORT, 'F2') }];
  refuses([...keys, { audit_key: key(REPORT, 'F9') }], /no finding/u);
  refuses([...keys, { audit_key: key(REPORT, 'N1') }], /no finding/u, undefined);
  refuses([keys[0]], /left out.*number two/su);
  refuses([], /left out/u);
  refuses(keys, /moved|head/u, { view: { headRefOid: LATER } });
  sidecar(r, REPORT, both, { pr: 'acme/notes#8' });
  refuses(keys, /acme\/notes#8/u);
  sidecar(r, REPORT, both, { pr: undefined, head: undefined });
  refuses(keys, /pull request|pr/u);
});

test('record cleans every title, of any length, and a forged title with a hidden character exits 3', (t) => {
  const short = repo(t);
  assert.deepEqual(recorded(t, short, [finding('F1', 'a')]).items.map(({ title }) => title), ['a'], 'a short title stays: the id and its quotes do the work');
  const r = repo(t);
  const messy = 'Line one\nLine\ttwo \u202Ehidden\u0007 here';
  const written = recorded(t, r, [finding('F1', messy), finding('F2', `${'long '.repeat(60)}end`)]);
  assert.equal(written.items[0].title, 'Line one Line two hidden here');
  assert.equal([...written.items[1].title].length, 200);
  const shown = run(t, r, ['status', '7']);
  assert.ok(shown.out.every((line) => !line.includes('\n')), 'no line break reaches stdout');
  rewrite(r, (value) => { value.items[0].title = 'Forged\ntitle with a break'; });
  assert.equal(status(t, r).code, 3, 'a control character in a record');
  rewrite(r, (value) => { value.items[0].title = 'Forged \u202Eformat character'; });
  assert.equal(status(t, r).code, 3, 'a format character in a record');
});

test('in a project run\'s issue session, answer, recheck, and post exit 3 with the line, and diff and record write nothing outside an attempt\'s clone', (t) => {
  const r = repo(t);
  recorded(t, r, [finding('F1', 'The save button hides')]);
  const issue = { env: { [ATTEMPT_ENV]: 'launch/ENG-1.1/0123456789abcdef' } };
  // Every file under the state folder and the state root's notes, with its text, so any write shows.
  const files = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).sort().map((name) => {
    const file = path.join(dir, name);
    let text = null;
    try {
      text = readFileSync(file, 'utf8');
    } catch {}
    return [name, text];
  }) : []);
  const notes = path.join(stateRoot(), 'feedback-folders');
  const before = [files(r.state), files(notes)];
  const items = itemsFile(r, [{ source: 'product-manager', title: 'The list loses its filter', kind: 'defect' }]);
  // diff and record hand over in the attempt's drop folder alone: from a folder that is no attempt's clone they stop first.
  for (const argv of [['diff', '7'], ['record', '7', '--items', items], ['record', URL7, '--none-found', '--read-by', 'product-manager']]) {
    const result = run(t, r, argv, {}, issue);
    assert.equal(result.code, 3, argv.join(' '));
    assert.match(result.err[0], /this folder is no attempt clone of a project run, so there is no drop folder to hand the read over in/u);
    assert.deepEqual([result.calls, result.writes], [[], []], `${argv.join(' ')}: no forge call`);
  }
  const forms = [
    ['answer', '7', 'PF1', 'fix-now'],
    ['answer', '7', 'PF1', 'decided', '--by', 'human', '--reason', 'Ship it'],
    ['recheck', '7', 'PF1', 'confirmed'],
    ['post', '7', '--body-file', path.join(r.state, 'tmp/body.md')],
  ];
  assert.deepEqual([...new Set(forms.map(([name]) => name))].sort(), [...HUMAN_ACTIONS].sort(), 'every action the Human runs');
  for (const argv of forms) {
    const result = run(t, r, argv, {}, issue);
    assert.equal(result.code, 3, argv.join(' '));
    assert.deepEqual(result.err, [`aidrian pr product-feedback: ${issueRefusal(7)}`], argv.join(' '));
    assert.match(result.err[0], /a project run's issue session does not answer, re-check, or post product feedback; the Human runs the pr-product-feedback skill on #7 in a session they attend/u);
    assert.deepEqual(result.calls, [], `${argv.join(' ')}: no forge call`);
    assert.deepEqual(result.writes, []);
  }
  assert.deepEqual([files(r.state), files(notes)], before, 'nothing under product-feedback/, the audits, or feedback-folders/ changed');
  // status and items still run there; an empty marker is no issue session.
  assert.equal(run(t, r, ['status', '7', '--json'], {}, issue).code, 2);
  assert.equal(run(t, r, ['items', '7', '--json'], {}, issue).code, 0);
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'fix-now'], {}, { env: { [ATTEMPT_ENV]: '' } }).code, 0, 'without the marker, as today');
});

test('in an issue session, status never reads clear from the clone\'s refs: GitHub decides, as the ready hold does', (t) => {
  // A stale clone: its origin refs and HEAD commit product feedback off, and GitHub's default branch has it on.
  const r = repo(t, { config: configText({ auto: false, files: ['src/ui/**'] }) });
  r.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  r.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  const issue = { env: { [ATTEMPT_ENV]: 'launch/ENG-1.1/0123456789abcdef' } };
  const plain = status(t, r);
  assert.deepEqual([plain.code, plain.json.reason, plain.calls.length], [0, 'off', 0], 'without the marker: git says off, with no gh call, as today');
  const strict = status(t, r, {}, issue);
  assert.deepEqual([strict.code, strict.json.reason], [2, 'not_run'], strict.err.join('\n'));
  assert.ok(strict.calls.some((args) => args[3] === 'repos/acme/notes'), 'the default branch from GitHub, never origin/HEAD');
  // The ready hold refuses the same case under an issue mark, and lets it run with none.
  const fake = fakeGh();
  const forge = (cwd, options) => createGithubForge({ ...options, cwd, run: (args) => fake.gh(args) });
  const hold = (mark) => readyCheck('gh pr ready 7', { cwd: r.dir, env: {}, now: () => 0, forge, unattendedMark: mark });
  assert.match(hold(() => ({ issue: 'ENG-1', root: null, cwd: r.dir })) ?? '', /still owed/u);
  assert.equal(hold(() => null), null);
});

test('post takes the record\'s lock under product-feedback/ before any forge call that reads or posts the comment', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && `${SKIP_REQUIRES}folder modes that bind this user` }, (t) => {
  const r = repo(t);
  recorded(t, r, [finding('F1', 'The save button hides')]);
  const body = bodyAt(r, 'Plain words.');
  // A folder no write reaches, as a confined session's sandbox leaves product-feedback/: the lock is refused first.
  const folder = path.dirname(r.file);
  chmodSync(folder, 0o555);
  let refused;
  try {
    refused = run(t, r, ['post', '7', '--body-file', body]);
  } finally {
    chmodSync(folder, 0o755);
  }
  assert.equal(refused.code, 3, refused.err.join('\n'));
  assert.deepEqual(refused.writes, [], 'nothing posted');
  assert.ok(!refused.calls.some((args) => args[0] === 'api' && (args[3] === 'user' || /comments/u.test(args[3] ?? ''))), 'no comment read either');
  assert.equal(recordOf(r).comment_id, null);
  const posted = run(t, r, ['post', '7', '--body-file', body]);
  assert.equal(posted.code, 0, posted.err.join('\n'));
  assert.equal(recordOf(r).comment_id, 901);
});

test('record and recheck read the repository, the number, and the head from gh, never from an argument', (t) => {
  const r = repo(t);
  recorded(t, r, [finding('F1', 'Finding number one')]);
  assert.equal(run(t, r, ['record', '7', '--repo', 'evil/repo']).code, 3, 'no flag names a repository');
  assert.equal(run(t, r, ['record', '7', '--head', LATER]).code, 3, 'no flag names a head');
  assert.equal(run(t, r, ['recheck', '7', 'PF1', 'reopened', '--head', LATER]).code, 3);
  // A URL's repository is held to the checkout's remotes.
  const foreign = run(t, r, ['status', 'https://github.com/other/notes/pull/7', '--json']);
  assert.equal(foreign.code, 3);
  assert.match(foreign.err.join('\n'), /not a remote/u);
  // gh's answer is too, for a bare number.
  const moved = run(t, r, ['status', '7', '--json'], { view: { url: 'https://github.com/other/notes/pull/7' } });
  assert.equal(moved.code, 3);
  // A URL reaches gh with its host, so a GitHub Enterprise checkout reads the right one.
  const viaUrl = run(t, r, ['status', URL7, '--json']);
  assert.deepEqual([...viaUrl.calls[0].slice(0, 3), ...viaUrl.calls[0].slice(-2)], ['pr', 'view', '7', '--repo', 'github.com/acme/notes']);
  assert.ok(viaUrl.calls.slice(1).every((args) => args.slice(0, 3).join(' ') === 'api --hostname github.com'));
});

test('record keeps every unanswered item and never lowers a kind', (t) => {
  const r = repo(t);
  const pm = { source: 'product-manager', title: 'Who may cancel', kind: 'choice' };
  recorded(t, r, [finding('F1', 'Finding number one')], { extra: [pm] });
  const again = itemsFile(r, [{ audit_key: key(REPORT, 'F1') }, { ...pm, kind: 'minor' }]);
  assert.equal(run(t, r, ['record', '7', '--report', REPORT, '--items', again]).code, 0);
  const after = recordOf(r);
  assert.deepEqual(after.items.map(({ id, kind }) => [id, kind]), [['PF1', 'defect'], ['PF2', 'choice']], 'one item each, ids kept, kinds kept');
  const dropped = itemsFile(r, [{ audit_key: key(REPORT, 'F1') }]);
  assert.equal(run(t, r, ['record', '7', '--report', REPORT, '--items', dropped]).code, 0);
  assert.equal(recordOf(r).items.length, 2, 'a product-manager item left out of the next run stays');
  // A kept persona item never lowers its kind, when the sidecar now reads lower.
  sidecar(r, REPORT, [finding('F1', 'Finding number one', { severity: 'polish' })]);
  assert.equal(run(t, r, ['record', '7', '--report', REPORT, '--items', dropped]).code, 0);
  assert.equal(recordOf(r).items[0].kind, 'defect');
  // A later run with no sidecar keeps the report it named.
  assert.equal(run(t, r, NONE_FOUND).code, 0);
  assert.deepEqual([recordOf(r).report, recordOf(r).items.length], [REPORT, 2]);
  // The comment id survives a record.
  rewrite(r, (value) => { value.comment_id = 44; });
  assert.equal(run(t, r, NONE_FOUND).code, 0);
  assert.equal(recordOf(r).comment_id, 44);
  // A record it cannot read is never replaced.
  writeFileSync(r.file, '{ broken');
  assert.equal(run(t, r, NONE_FOUND).code, 3);
  assert.equal(readFileSync(r.file, 'utf8'), '{ broken');
});

// The read a branch overtook: the docs did not settle three choices, the branch wrote the rules into the docs, and a
// fresh read finds them settled and one new choice in their place. Without `--supersede` that second `record` adds its
// items beside the first read's, which leaves more owed than before, so re-reading makes the gate worse. With it, the
// fresh read replaces the earlier product-manager read: each item it did not find again is marked with this read and
// owed nothing, and the record keeps every one of them.
const SUPERSEDE = ['--supersede', '--read-head', HEAD, '--read-base', 'main'];

test('record --supersede marks the product-manager items a fresh read did not find again, and the record keeps them', (t) => {
  // process-proof: the owed count across three reads is what status reads from the one record on disk, which record wrote itself.
  const r = repo(t);
  const choice = (title) => ({ source: 'product-manager', title, kind: 'choice' });
  const first = [choice('Who may cancel a booking'), choice('What a cancelled table shows'), choice('When a refund is owed')];
  assert.equal(run(t, r, ['record', '7', '--items', itemsFile(r, first)]).code, 0);
  assert.equal(status(t, r).json.owed.length, 3, 'the docs settle none of the three');

  // The branch wrote those rules into the docs. The fresh read finds one new choice, and none of the three.
  const fresh = itemsFile(r, [choice('Which refund reaches a split bill')], 'fresh.json');
  const added = run(t, r, ['record', '7', '--items', fresh, ...SUPERSEDE]);
  assert.equal(added.code, 0, added.err.join('\n'));
  // The line names the items this run marked, by id. `items` lists every item that stands marked, earlier reads'
  // included, and carries no `recorded_at`, so this line is the only place a reader learns which marks are this run's.
  assert.match(added.out.join('\n'), /recorded 4 items for #7 at .*, superseding 3 the earlier read found \(PF1 PF2 PF3\)/u);
  const owed = status(t, r).json.owed;
  assert.deepEqual(owed.map(({ id, title }) => [id, title]), [['PF4', 'Which refund reaches a split bill']], 'the fresh read is what is owed, and nothing beside it');
  const after = recordOf(r);
  assert.equal(after.items.length, 4, 'every item of the earlier read is kept: the record is the audit trail of both');
  assert.deepEqual(after.items.map(({ superseded }) => superseded?.head ?? null), [HEAD, HEAD, HEAD, null]);
  assert.equal(after.items[0].superseded.at, after.recorded_at, 'the mark names the read that replaced it');
  assert.ok(!('superseded' in after.items[3]), 'an item this read found carries no mark at all');
  const listed = run(t, r, ['items', '7', '--json']);
  const read = JSON.parse(listed.out.join('\n')).items;
  assert.deepEqual(read.map(({ state }) => state), ['superseded', 'superseded', 'superseded', 'unanswered']);
  assert.deepEqual(read[0].superseded, after.items[0].superseded, 'a reader tells a superseded read from the live one');
  assert.deepEqual([read[0].command, read[0].ask], [null, null], 'nothing to ask about a superseded item');

  // A third read that does not find them either leaves the mark of the read that first retired each one. Its clock is
  // fixed to the second read's own time, so a line built from the marks' times would name those three again: the ids
  // come from the merge, which marked none here, and the clause is absent.
  const atSecond = () => new Date(after.recorded_at);
  const third = run(t, r, ['record', '7', '--items', itemsFile(r, [choice('Which refund reaches a split bill')], 'third.json'), ...SUPERSEDE], {}, { now: atSecond });
  assert.equal(third.code, 0, third.err.join('\n'));
  assert.equal(recordOf(r).items[0].superseded.at, after.recorded_at, 'the mark still names the read that retired it');
  // The whole line, path included, rather than a search for words: a temporary folder holding `PF1` or `superseding`
  // would fail a search that was right, and a search of the text before the path would miss a clause printed after it.
  assert.equal(third.out.join('\n'), `recorded 4 items for #7 at ${HEAD.slice(0, 7)}: ${r.file}`, 'this read superseded none of its own, at the same millisecond, and names no earlier read\'s item');

  // A read that finds the gap again takes the mark off: this read did find it.
  const again = itemsFile(r, [choice('Who may cancel a booking')], 'again.json');
  assert.equal(run(t, r, ['record', '7', '--items', again]).code, 0);
  assert.ok(!('superseded' in recordOf(r).items[0]), 'the mark goes off the item this read found again');
  assert.deepEqual(status(t, r).json.owed.map(({ id }) => id), ['PF1', 'PF4']);
});

test('a read that gives one product-manager title twice records one item, so a later read of that title supersedes nothing', (t) => {
  // process-proof: the items and the marks are what record wrote to the one record on disk, and the line it printed.
  const r = repo(t);
  const twice = [{ source: 'product-manager', title: 'Who may cancel a booking', kind: 'minor' }, { source: 'product-manager', title: ' Who may cancel a booking ', kind: 'choice' }];
  assert.equal(run(t, r, ['record', '7', '--items', itemsFile(r, twice)]).code, 0);
  assert.deepEqual(recordOf(r).items.map(({ id, title, kind }) => [id, title, kind]), [['PF1', 'Who may cancel a booking', 'choice']], 'one item, at the higher kind, as a hand-over keeps it');

  // Two items under one title would let this read match the first and mark the second, which it did return.
  const again = run(t, r, ['record', '7', '--items', itemsFile(r, [twice[0]], 'again.json'), ...SUPERSEDE]);
  assert.equal(again.code, 0, again.err.join('\n'));
  assert.equal(again.out.join('\n'), `recorded 1 item for #7 at ${HEAD.slice(0, 7)}: ${r.file}`, 'this read superseded nothing');
  assert.ok(recordOf(r).items.every((item) => !('superseded' in item)));
});

test('--supersede never marks an item that holds a decision, and needs this run\'s own product-manager read', (t) => {
  // process-proof: the answer a supersede must leave alone is the one answer --by human wrote into that record, beside a committed config.
  const r = repo(t);
  const choice = (title) => ({ source: 'product-manager', title, kind: 'choice' });
  const items = [choice('Who may cancel a booking'), choice('What a cancelled table shows')];
  assert.equal(run(t, r, ['record', '7', '--items', itemsFile(r, items)]).code, 0);
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'documented', '--by', 'human', '--doc', 'docs/rules.md#Cancelling']).code, 0);

  // A read that found nothing supersedes the rest, and leaves the Human's answer exactly as it stands.
  const none = run(t, r, [...NONE_FOUND, ...SUPERSEDE]);
  assert.equal(none.code, 0, none.err.join('\n'));
  const after = recordOf(r);
  assert.ok(!('superseded' in after.items[0]), 'an answered item is never marked');
  assert.equal(after.items[0].answer.decision, 'documented', 'and keeps the answer the Human gave');
  assert.equal(after.items[1].superseded.head, HEAD);
  assert.equal(status(t, r).json.state, 'clear');

  // A session's own decision is no answer on a choice, and is left alone too: a supersede writes none and removes none.
  rewrite(r, (value) => { delete value.items[1].superseded; value.items[1].answer = { decision: 'drop', reason: 'gone', date: today() }; });
  assert.equal(run(t, r, [...NONE_FOUND, ...SUPERSEDE]).code, 0);
  assert.ok(!('superseded' in recordOf(r).items[1]), 'a session\'s own decision is left alone too');
  assert.equal(recordOf(r).items[1].answer.decision, 'drop');
  assert.deepEqual(status(t, r).json.owed.map(({ id }) => id), ['PF2'], 'it stays owed, as the table reads it');

  // The flag says a product-manager read replaced the earlier one, so it needs that read.
  const bare = run(t, r, ['record', '7', '--items', itemsFile(r, items), ...SUPERSEDE]);
  assert.equal(bare.code, 0, 'items of its own are that read');
  sidecar(r, REPORT, [finding('F1', 'The save button hides')]);
  const walk = itemsFile(r, [{ audit_key: key(REPORT, 'F1') }], 'walk.json');
  const persona = run(t, r, ['record', '7', '--report', REPORT, '--items', walk, ...SUPERSEDE]);
  assert.equal(persona.code, 3);
  assert.match(persona.err.join('\n'), /--supersede says this run's product-manager read replaces the earlier one/u);
  assert.equal(recordOf(r).items.length, 2, 'and nothing was recorded');

  // A run whose product read found nothing says so beside its report, and supersedes what the earlier read found.
  rewrite(r, (value) => { value.items[1].answer = null; });
  const named = run(t, r, ['record', '7', '--report', REPORT, '--items', walk, ...SUPERSEDE, '--read-by', 'product-manager']);
  assert.equal(named.code, 0, named.err.join('\n'));
  const beside = recordOf(r);
  assert.equal(beside.read_by, 'product-manager', 'the record keeps the read that named itself');
  assert.deepEqual(beside.items.map(({ source, superseded }) => [source, Boolean(superseded)]), [['product-manager', false], ['product-manager', true], ['persona', false]]);
  assert.deepEqual(status(t, r).json.owed.map(({ id }) => id), ['PF3'], 'the persona finding is owed, and the overtaken choice is not');
  const wrong = run(t, r, ['record', '7', '--items', itemsFile(r, items), ...SUPERSEDE, '--read-by', 'human']);
  assert.equal(wrong.code, 3);
  assert.match(wrong.err.join('\n'), /--read-by names the read that found nothing/u);
  const alone = run(t, r, ['record', '7', '--items', itemsFile(r, items), '--read-by', 'product-manager']);
  assert.equal(alone.code, 3);
  assert.match(alone.err.join('\n'), /--read-by goes with --none-found, or with --supersede/u);
});

// A supersede retires items, so the read it stands for is held to what gh reports now: a read taken before a push, or
// before a retarget, would otherwise retire what a read of the diff that push or retarget made had found. A read is of
// a diff, and a diff is a base against a head, so a retarget that leaves the head alone moves the read all the same:
// this is handedStands' rule, which counts a handed read only of that head against that base branch.
test('--supersede names the head and the base its read was of, and is refused when either moved under it', (t) => {
  // process-proof: a refusal that recorded nothing is read back off the record file, which only a real record call leaves there.
  const r = repo(t);
  const items = itemsFile(r, [{ source: 'product-manager', title: 'Who may cancel a booking', kind: 'choice' }]);
  assert.equal(run(t, r, ['record', '7', '--items', items]).code, 0);
  const fresh = itemsFile(r, [{ source: 'product-manager', title: 'Which refund reaches a split bill', kind: 'choice' }], 'fresh.json');

  const pairing = /--supersede retires the items of the read it replaces, so it names what that read was of/u;
  for (const flags of [['--supersede'], ['--supersede', '--read-head', HEAD], ['--supersede', '--read-base', 'main'], ['--read-head', HEAD], ['--read-base', 'main'], ['--read-head', HEAD, '--read-base', 'main']]) {
    const refused = run(t, r, ['record', '7', '--items', fresh, ...flags]);
    assert.equal(refused.code, 3, flags.join(' '));
    assert.match(refused.err.join('\n'), pairing, flags.join(' '));
  }

  // The read was of the head before the push, and gh reports the new one: nothing is recorded, and nothing retired.
  const moved = run(t, r, ['record', '7', '--items', fresh, '--supersede', '--read-head', LATER, '--read-base', 'main']);
  assert.equal(moved.code, 3);
  assert.match(moved.err.join('\n'), /the product-manager read is of bbbbbbb against main, and #7 is at aaaaaaa against main now/u);
  assert.deepEqual(recordOf(r).items.map(({ id }) => id), ['PF1'], 'the record is untouched');
  assert.deepEqual(status(t, r).json.owed.map(({ id }) => id), ['PF1']);

  // A retarget leaves the head exactly where it was, so the head alone would pass for a read of a comparison that is
  // gone. The read was of main, and gh reports release: the diff it was of no longer exists, and nothing is retired.
  const retargeted = run(t, r, ['record', '7', '--items', fresh, ...SUPERSEDE], ON_RELEASE);
  assert.equal(retargeted.code, 3);
  assert.match(retargeted.err.join('\n'), /the product-manager read is of aaaaaaa against main, and #7 is at aaaaaaa against release now/u);
  assert.deepEqual(recordOf(r).items.map(({ id }) => id), ['PF1'], 'the record is untouched');

  // The head is read once more right before the lock, after the read of who opened the pull request and the sidecar:
  // a push in that window would otherwise let this older read retire the items of a read of the head it made.
  let views = 0;
  const pushes = (args) => {
    if (args[0] === 'pr' && args[1] === 'view') views += 1;
    return fakeGh({ view: views > 1 ? { headRefOid: LATER } : {} }).gh(args);
  };
  const raced = run(t, r, ['record', '7', '--items', fresh, ...SUPERSEDE], {}, { gh: pushes });
  assert.equal(raced.code, 3);
  assert.match(raced.err.join('\n'), /the product-manager read is of aaaaaaa against main, and #7 is at bbbbbbb against main now/u);
  assert.ok(views > 1, 'the head was read again, after the first check passed');
  assert.deepEqual(recordOf(r).items.map(({ id }) => id), ['PF1'], 'and nothing was written');

  // That read must still hold at the write, whatever the head says: another session writing the record in the window
  // is the write this read knows nothing about, so the second view stages one, and the lock finds the record changed.
  // The forge read stays outside the lock, so gh never holds the record past the wait another writer gives it.
  // The write is staged from the forge read because that is the only seam in the window: between the read returning
  // and the lock there is no call of this command's own, and a write during the lock's own wait takes a second process
  // contending it, which is the residual docs/config.md states and which jsonl.mjs holds.
  // The lock the command takes, as it stands on disk: an unreleased generation of the record's own lock.
  const folder = path.dirname(r.file);
  const locked = () => readdirSync(folder).filter((name) => /^record\.json\.lock\.\d+$/u.test(name)).some((name) => !existsSync(path.join(folder, `${name}.released`)));
  let reads = 0;
  let lockedDuringRead = null;
  const meanwhile = (args) => {
    if (args[0] === 'pr' && args[1] === 'view' && (reads += 1) === 2) {
      lockedDuringRead = locked();
      const record = recordOf(r);
      writeFileSync(r.file, JSON.stringify({ ...record, items: [...record.items, { ...record.items[0], id: 'PF9', title: 'A gap another session recorded' }] }));
    }
    return fakeGh().gh(args);
  };
  const overtaken = run(t, r, ['record', '7', '--items', fresh, ...SUPERSEDE], {}, { gh: meanwhile });
  assert.equal(overtaken.code, 3);
  assert.match(overtaken.err.join('\n'), /the record of #7 was written while this run read the head, so nothing was recorded/u);
  // The way out it names is the whole point of the refusal: a session told to record the same read again would
  // supersede the item that other session added, which this read never saw. So the instruction is asserted, not only
  // the refusal, and reverting it to "record the read again" fails here.
  assert.match(overtaken.err.join('\n'), /run items to read what it holds now, and take the product-manager read again over those items before superseding any of them/u);
  assert.doesNotMatch(overtaken.err.join('\n'), /record the read again/u);
  assert.deepEqual(recordOf(r).items.map(({ id }) => id), ['PF1', 'PF9'], 'the other session\'s record stands, with nothing of this run in it');
  assert.ok(recordOf(r).items.every(({ superseded }) => superseded === undefined), 'and nothing of it was retired');
  assert.equal(lockedDuringRead, false, 'the forge read is taken without the record\'s lock, so gh never holds it');

  // A run that names the base it really read records as any other does, so the check holds no honest read back.
  const onRelease = run(t, r, ['record', '7', '--items', fresh, '--supersede', '--read-head', HEAD, '--read-base', 'release'], { ...ON_RELEASE, files: { [BASE_FILE]: configText() } });
  assert.equal(onRelease.code, 0, onRelease.err.join('\n'));
  assert.equal(recordOf(r).items[0].superseded.head, HEAD, 'the item the fresh read did not find is marked');
});

// Neither flag of a supersede is ignored by the hand-over: a run that gave one would otherwise read the gate's receipt
// as having retired what it named, and the hand-over carries no supersede at all.
test('every flag of a supersede is refused in a project run\'s issue session, which hands the read over', (t) => {
  // process-proof: the refusal must come from the command reading this checkout's own items file and committed config.
  const r = repo(t);
  const issue = { env: { [ATTEMPT_ENV]: 'launch/ENG-1.1/0123456789abcdef' } };
  const items = itemsFile(r, [{ source: 'product-manager', title: 'Who may cancel a booking', kind: 'choice' }]);
  for (const flag of [['--supersede'], ['--read-head', HEAD], ['--read-base', 'main'], ['--supersede', '--read-head', HEAD, '--read-base', 'main']]) {
    const refused = run(t, r, ['record', '7', '--items', items, ...flag], {}, issue);
    assert.equal(refused.code, 3, flag.join(' '));
    assert.match(refused.err.join('\n'), /goes with a record a session writes itself: an issue session hands the read over/u);
    assert.deepEqual(refused.calls, [], `${flag.join(' ')}: it stops before the forge`);
  }
});

test('a superseded mark is read strictly, so no mark nobody wrote clears a gate', (t) => {
  // process-proof: the mark under test is edited into the record file itself, and every reader under test exits from that file.
  const r = repo(t);
  const items = itemsFile(r, [{ source: 'product-manager', title: 'Who may cancel a booking', kind: 'choice' }]);
  assert.equal(run(t, r, ['record', '7', '--items', items]).code, 0);
  const mark = (value) => { rewrite(r, (record) => { record.items[0].superseded = value; }); };
  const WHEN = '2026-12-30T00:00:00.000Z';
  const broken = [
    [{}, 'no read at all'],
    [{ at: WHEN }, 'no head'],
    [{ head: HEAD }, 'no time'],
    [true, 'not an object'],
    [{ at: '', head: '' }, 'two empty strings'],
    [{ at: WHEN, head: 'HEAD' }, 'a head that is no commit id'],
    [{ at: WHEN, head: HEAD.slice(0, 7) }, 'a head shortened to its prefix'],
    [{ at: 'yesterday', head: HEAD }, 'a time that cannot be read'],
    [{ at: '0', head: HEAD }, 'a time a bare parse would take as the year 2000'],
    [{ at: '2026-02-30T00:00:00.000Z', head: HEAD }, 'a day February does not have, which a parse rolls into March'],
    [{ at: WHEN.replace('.000Z', 'Z'), head: HEAD }, 'a time written in another of the forms a parse takes'],
  ];
  for (const [value, why] of broken) {
    mark(value);
    const refused = status(t, r);
    assert.equal(refused.code, 3, why);
    assert.match(refused.err.join('\n'), /the superseded mark of item PF1 names no read/u, why);
  }
  mark({ at: WHEN, head: HEAD });
  assert.equal(status(t, r).json.state, 'clear', 'the mark the write leaves is read');
  // A persona item is one no supersede ever marks, so a mark on one is a record that cannot be read.
  rewrite(r, (record) => { delete record.items[0].superseded; });
  recorded(t, r, [finding('F1', 'The save button hides')], { report: NEXT });
  rewrite(r, (record) => { record.items.at(-1).superseded = { at: record.recorded_at, head: HEAD }; });
  const walked = status(t, r);
  assert.equal(walked.code, 3);
  assert.match(walked.err.join('\n'), /is marked superseded, which only a product-manager item is/u);
});

test('a second record from a superseding sidecar keeps the open item under the new key with its decision copied, and adds no duplicate', (t) => {
  const r = repo(t);
  recorded(t, r, [finding('F1', 'Hidden save button'), finding('F2', 'Slow bookings list'), finding('F3', 'Confusing words')]);
  decide(r, REPORT, 'F1', { decision: 'decided', by: 'human', reason: 'Keep it' });
  decide(r, REPORT, 'F2', { decision: 'defer', by: 'human', reason: 'Later' });
  const carried = [finding('F1', 'Save button is hidden'), finding('F2', 'Slow bookings list'), finding('F3', 'A new problem here')];
  sidecar(r, NEXT, carried, { supersedes: REPORT, carried_forward: ['F1'], not_rechecked: ['F3'], head: LATER });
  const items = itemsFile(r, [{ audit_key: key(NEXT, 'F1'), carried_from: key(REPORT, 'F1') }, { audit_key: key(NEXT, 'F2') }, { audit_key: key(NEXT, 'F3') }]);
  const result = run(t, r, ['record', '7', '--report', NEXT, '--items', items], { view: { headRefOid: LATER } });
  assert.equal(result.code, 0, result.err.join('\n'));
  const after = recordOf(r);
  assert.deepEqual([after.report, after.head], [NEXT, LATER]);
  const one = after.items.find((each) => each.id === 'PF1');
  assert.deepEqual([one.audit_key, one.kind, one.title, one.head], [key(NEXT, 'F1'), 'defect', 'Save button is hidden', LATER], 'the open item now points at the new finding');
  const triage = readTriage(r.audits);
  assert.deepEqual([triage.reports[NEXT].F1.decision, triage.reports[NEXT].F1.by, triage.reports[NEXT].F1.reason], ['decided', 'human', 'Keep it'], 'its decision is copied through recordDecision');
  assert.deepEqual(after.items.map(({ id }) => id), ['PF1', 'PF2', 'PF3', 'PF4', 'PF5'], 'the two new findings are added; no duplicate of the carried one');
  assert.deepEqual(after.items.filter((each) => each.id !== 'PF1').map(({ audit_key: at }) => at), [key(REPORT, 'F2'), key(REPORT, 'F3'), key(NEXT, 'F2'), key(NEXT, 'F3')], 'an earlier item that was not carried keeps its own key');
  // A carried key with a matching title needs no carried_from.
  const titled = repo(t);
  recorded(t, titled, [finding('F1', 'The same title')]);
  sidecar(titled, NEXT, [finding('F1', 'The same title')], { supersedes: REPORT, carried_forward: ['F1'], head: LATER });
  const same = run(t, titled, ['record', '7', '--report', NEXT, '--items', itemsFile(titled, [{ audit_key: key(NEXT, 'F1') }])], { view: { headRefOid: LATER } });
  assert.equal(same.code, 0, same.err.join('\n'));
  assert.deepEqual(recordOf(titled).items.map(({ id, audit_key: at }) => [id, at]), [['PF1', key(NEXT, 'F1')]]);
  // A carried key no new finding takes is refused, never a silent duplicate.
  const lost = repo(t);
  recorded(t, lost, [finding('F1', 'The older words')]);
  sidecar(lost, NEXT, [finding('F1', 'The newer words')], { supersedes: REPORT, carried_forward: ['F1'], head: LATER });
  const refused = run(t, lost, ['record', '7', '--report', NEXT, '--items', itemsFile(lost, [{ audit_key: key(NEXT, 'F1') }])], { view: { headRefOid: LATER } });
  assert.equal(refused.code, 3);
  assert.match(refused.err.join('\n'), /carried_from/u);
  // A carried_from the sidecar does not carry is refused too.
  const stray = repo(t);
  recorded(t, stray, [finding('F1', 'The older words')]);
  sidecar(stray, NEXT, [finding('F1', 'The newer words')], { supersedes: REPORT, not_rechecked: ['F1'], head: LATER });
  assert.equal(run(t, stray, ['record', '7', '--report', NEXT, '--items', itemsFile(stray, [{ audit_key: key(NEXT, 'F1'), carried_from: key(REPORT, 'F1') }])], { view: { headRefOid: LATER } }).code, 3);
});

// Carries the one item recorded under REPORT onto `next` under NEXT, at a new head.
function carryOnto(t, r, next) {
  sidecar(r, NEXT, [next], { supersedes: REPORT, carried_forward: ['F1'], head: LATER });
  const later = { view: { headRefOid: LATER } };
  const result = run(t, r, ['record', '7', '--report', NEXT, '--items', itemsFile(r, [{ audit_key: key(NEXT, 'F1'), carried_from: key(REPORT, 'F1') }])], later);
  assert.equal(result.code, 0, result.err.join('\n'));
  return later;
}

test('a carry raises the kind to the new finding\'s, so a polish item on a blocker or a product manager\'s finding reads owed', (t) => {
  const polish = finding('F1', 'A small polish item', { severity: 'polish' });
  for (const [next, kind] of [[finding('F1', 'Now a walked blocker', { severity: 'blocker', evidence_level: 'walked' }), 'defect'], [finding('F1', 'Now a rule to decide', { owner: 'product-manager' }), 'choice']]) {
    const r = repo(t);
    recorded(t, r, [polish]);
    // Not an answer on a minor item, so the item is open and the carry takes it.
    decide(r, REPORT, 'F1', { decision: 'drop', by: null, reason: 'session' });
    const later = carryOnto(t, r, next);
    const [item] = recordOf(r).items;
    assert.equal(item.kind, kind);
    const owed = status(t, r, later);
    assert.deepEqual([owed.code, owed.json.owed[0].state], [2, 'unanswered'], kind);
  }
  // A kind never falls on a carry.
  const r = repo(t);
  recorded(t, r, [finding('F1', 'A rule to decide', { owner: 'product-manager' })]);
  carryOnto(t, r, finding('F1', 'Now only polish', { severity: 'polish' }));
  assert.equal(recordOf(r).items[0].kind, 'choice');
});

test('an older confirmed re-check does not survive a carry', (t) => {
  const r = repo(t);
  recorded(t, r, [finding('F1', 'A rule to decide', { owner: 'product-manager' })]);
  // A session's fix-now on a choice is no answer, so the item is open, with a re-check on it.
  decide(r, REPORT, 'F1', { decision: 'fix-now', by: null });
  rewrite(r, (value) => { value.items[0].rechecked = { status: 'confirmed', head: LATER, date: '2026-11-03' }; });
  const later = carryOnto(t, r, finding('F1', 'The rule, once more', { owner: 'product-manager' }));
  assert.equal(recordOf(r).items[0].rechecked, null);
  assert.equal(status(t, r, later).code, 2);
});

test('the copy never overwrites a decision the new key already holds', (t) => {
  const r = repo(t);
  recorded(t, r, [finding('F1', 'Hidden save button')]);
  decide(r, REPORT, 'F1', { decision: 'fix-now', by: null });
  decide(r, NEXT, 'F1', { decision: 'issue', by: 'product-manager', issue: 'A-1' });
  carryOnto(t, r, finding('F1', 'Save button is hidden'));
  assert.deepEqual([readTriage(r.audits).reports[NEXT].F1.decision, readTriage(r.audits).reports[NEXT].F1.issue], ['issue', 'A-1']);
});

test('a key already holding the Human\'s decision when record adopts it stays owed, on a first run and a later one, until an answer', (t) => {
  // A first run: the decision is there before any record.
  const first = repo(t);
  sidecar(first, REPORT, [finding('F1', 'Hidden save button')]);
  decide(first, REPORT, 'F1', { decision: 'drop', by: 'human', reason: 'gone', date: today() });
  assert.equal(run(t, first, ['record', '7', '--report', REPORT, '--items', itemsFile(first, [{ audit_key: key(REPORT, 'F1') }])]).code, 0);
  assert.equal(status(t, first).json.reason, 'unanswered');
  assert.ok(recordOf(first).items[0].unasked_decision);
  // The same answer, given through `answer`, counts: it has its own time.
  assert.equal(run(t, first, ['answer', '7', 'PF1', 'drop', '--by', 'human', '--reason', 'gone']).code, 0);
  assert.match(readTriage(first.audits).reports[REPORT].F1.at, /^\d{4}-\d{2}-\d{2}T/u);
  assert.deepEqual([status(t, first).code, status(t, first).json.reason], [0, 'nothing_open']);
  // A later run, a new finding.
  const later = repo(t);
  recorded(t, later, [finding('F1', 'Hidden save button')]);
  sidecar(later, NEXT, [finding('F1', 'A brand new finding')], { supersedes: REPORT, not_rechecked: ['F1'], head: LATER });
  decide(later, NEXT, 'F1', { decision: 'drop', by: 'human', reason: 'gone' });
  const on = { view: { headRefOid: LATER } };
  assert.equal(run(t, later, ['record', '7', '--report', NEXT, '--items', itemsFile(later, [{ audit_key: key(NEXT, 'F1') }])], on).code, 0);
  assert.deepEqual(status(t, later, on).json.owed.map(({ id }) => id), ['PF1', 'PF2']);
  // A later run, a carried finding whose new key holds the decision: not copied by record, so owed.
  const carried = repo(t);
  recorded(t, carried, [finding('F1', 'Hidden save button')]);
  decide(carried, NEXT, 'F1', { decision: 'drop', by: 'human', reason: 'gone' });
  const after = carryOnto(t, carried, finding('F1', 'Save button is hidden'));
  assert.equal(status(t, carried, after).json.reason, 'unanswered');
  // A decision record copied itself counts: the Human gave it on an item the record held.
  const copied = repo(t);
  recorded(t, copied, [finding('F1', 'Hidden save button')]);
  decide(copied, REPORT, 'F1', { decision: 'decided', by: 'human', reason: 'Keep it' });
  const moved = carryOnto(t, copied, finding('F1', 'Save button is hidden'));
  assert.ok(!('unasked_decision' in recordOf(copied).items[0]));
  decide(copied, NEXT, 'F1', { decision: 'drop', by: 'human', reason: 'done' });
  assert.equal(status(t, copied, moved).json.reason, 'nothing_open');
  // A later decision through audits record, of other fields, replaces the one found.
  decide(carried, NEXT, 'F1', { decision: 'defer', by: 'human', reason: 'next cycle' });
  assert.equal(status(t, carried, after).json.reason, 'nothing_open');
});

test('itemState applies the table: what counts for each kind, and who may give it', () => {
  const state = (kind, entry, rechecked = null) => itemState({ kind, head: HEAD, rechecked }, entry);
  const by = (decision, who, more = {}) => ({ decision, by: who, ...more });
  const confirmed = { status: 'confirmed', head: LATER };
  // defect
  assert.equal(state('defect', null), 'unanswered');
  assert.equal(state('defect', by('fix-now', null)), 'not_rechecked', 'fix-now from anyone, a decision with no by being the session\'s');
  assert.equal(state('defect', by('fix-now', null), confirmed), 'answered');
  assert.equal(state('defect', by('fix-now', 'ux-specialist'), confirmed), 'answered');
  assert.equal(state('defect', by('drop', null, { reason: 'x' })), 'unanswered', 'a session\'s other decision does not count');
  assert.equal(state('defect', by('drop', 'human', { reason: 'x' })), 'answered');
  assert.equal(state('defect', by('decided', 'human', { reason: 'x' })), 'unanswered', 'decided is not final');
  // choice
  assert.equal(state('choice', by('drop', null, { reason: 'x' })), 'unanswered');
  assert.equal(state('choice', by('issue', 'product-manager', { issue: 'A-1' })), 'unanswered');
  assert.equal(state('choice', by('issue', 'human', { issue: 'A-1' })), 'answered');
  assert.equal(state('choice', by('decided', 'human', { reason: 'x' })), 'unanswered', 'decided alone stays owed');
  assert.equal(state('choice', by('fix-now', 'human')), 'not_rechecked');
  assert.equal(state('choice', by('fix-now', null), confirmed), 'unanswered', 'a session\'s fix-now on a choice does not count, confirmed or not');
  assert.equal(state('choice', by('fix-now', 'human'), confirmed), 'answered');
  // minor
  assert.equal(state('minor', by('defer', null, { reason: 'later' })), 'answered');
  assert.equal(state('minor', by('defer', null)), 'unanswered', 'defer needs its reason');
  assert.equal(state('minor', by('drop', null, { reason: 'x' })), 'unanswered');
  assert.equal(state('minor', by('drop', 'human', { reason: 'x' })), 'answered');
  assert.equal(state('minor', by('fix-now', 'human')), 'answered', 'no extra rule for a minor');
  // A re-check counts only as confirmed, at another head.
  assert.equal(state('defect', by('fix-now', null), { status: 'reopened', head: LATER }), 'not_rechecked');
  assert.equal(state('defect', by('fix-now', null), { status: 'confirmed', head: HEAD }), 'not_rechecked');
});

test('answer enforces the table: a choice takes only the Human, a minor refuses a session answer but defer, and decided alone is refused as no answer', (t) => {
  const r = repo(t);
  const polish = finding('F2', 'A tiny polish item', { severity: 'polish' });
  const choice = finding('F3', 'A rule to decide', { owner: 'product-manager' });
  recorded(t, r, [finding('F1', 'Something is broken'), polish, choice]);
  const answer = (...args) => run(t, r, ['answer', '7', ...args]);
  const refused = (args, pattern) => {
    const result = answer(...args);
    assert.equal(result.code, 3, args.join(' '));
    assert.match(result.err.join('\n'), pattern);
  };
  refused(['PF1', 'drop', '--reason', 'x'], /Human/u);
  refused(['PF2', 'drop', '--reason', 'x'], /Human/u);
  refused(['PF2', 'defer'], /reason/u);
  refused(['PF3', 'issue', '--issue', 'A-1'], /Human/u);
  refused(['PF3', 'decided', '--by', 'product-manager', '--reason', 'x'], /Human/u);
  refused(['PF3', 'decided'], /decided is not final/u);
  refused(['PF3', 'decided', '--by', 'product-manager', '--reason', 'x'], /decided is not final/u);
  refused(['PF3', 'decided', '--by', 'human', '--reason', 'Keep the rule'], /decided is not final.*documented --doc/u);
  refused(['PF3', 'bogus'], /decision must be/u);
  refused(['PF1', 'drop', '--by', 'human'], /drop needs --reason/u);
  refused(['PF9', 'fix-now'], /no item/u);
  assert.deepEqual(readTriage(r.audits).reports, {}, 'a refused answer records nothing');
  assert.equal(answer('PF2', 'defer', '--reason', 'next cycle').code, 0);
  assert.equal(answer('PF1', 'fix-now').code, 0);
  const owed = status(t, r).json.owed.map(({ id, state }) => [id, state]);
  assert.deepEqual(owed, [['PF1', 'not_rechecked'], ['PF3', 'unanswered']]);
  const triage = readTriage(r.audits).reports[REPORT];
  assert.deepEqual([triage.F2.decision, triage.F2.reason, triage.F2.by], ['defer', 'next cycle', null]);
  assert.equal(triage.F3, undefined, 'a decided that would answer nothing is not recorded');
  assert.equal(answer('PF3', 'documented', '--by', 'human', '--doc', 'docs/rules.md#Known gaps').code, 0);
  assert.deepEqual(status(t, r).json.owed.map(({ id }) => id), ['PF1'], 'the Human\'s final decision answers the choice');
  assert.ok(recordOf(r).items.every((item) => !('answer' in item)), 'nothing of a persona item\'s answer lands in the record');
});

test('answer goes through allowedDecisions: a held item takes the Human\'s decision before a fix, status names it, and covered has its own refusal', (t) => {
  const r = repo(t);
  recorded(t, r, [finding('F1', 'Something is broken')]);
  decide(r, REPORT, 'F1', { verdict: { value: 'silent', by: 'product-manager', reason: 'searched' } });
  const heldItem = run(t, r, ['answer', '7', 'PF1', 'fix-now']);
  assert.equal(heldItem.code, 3);
  assert.match(heldItem.err.join('\n'), /not open.*decided --by human/u);
  assert.match(status(t, r).json.owed[0].command, /^aidrian pr product-feedback answer 7 PF1 decided --by human/u, 'the command names what the held item takes');
  const { ask } = JSON.parse(run(t, r, ['items', '7', '--json']).out.join('\n')).items[0];
  assert.deepEqual(ask.options.map(({ label }) => label), ['Duplicate', 'Drop', 'Defer', 'Decided'], 'the question offers only what the held item takes');
  const covered = run(t, r, ['answer', '7', 'PF1', 'covered', '--by', 'human', '--reason', 'x']);
  assert.equal(covered.code, 3);
  assert.match(covered.err.join('\n'), /Not reached line/u);
  assert.ok(!/decided --by human/u.test(covered.err.join('\n')), 'covered is no question of a hold');
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'decided', '--by', 'human', '--reason', 'Fix it']).code, 0);
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'fix-now']).code, 0);
});

// Two answers at once: the first reads the hold, then another releases it and records the Human's final decision before
// the first writes. Checked against its first read, the first replaced that final decision with decided, and the item was
// owed again. The `now` seam runs between the first read and the write, so it stands in for the other invocation.
test('answer checks a decided against the decision read under the write lock, so a final decision given meanwhile stands', (t) => {
  const r = repo(t);
  recorded(t, r, [finding('F1', 'Something is broken')]);
  decide(r, REPORT, 'F1', { verdict: { value: 'silent', by: 'product-manager', reason: 'searched' } });
  let meanwhile = false;
  const now = () => {
    if (!meanwhile) {
      meanwhile = true;
      const at = new Date(Date.now() + 1000).toISOString();
      decide(r, REPORT, 'F1', { decision: 'decided', by: 'human', reason: 'Fix it', at });
      decide(r, REPORT, 'F1', { decision: 'documented', by: 'human', doc: 'docs/rules.md#Known gaps', at: new Date(Date.now() + 2000).toISOString() });
    }
    return new Date();
  };
  const late = run(t, r, ['answer', '7', 'PF1', 'decided', '--by', 'human', '--reason', 'Keep it'], {}, { now });
  assert.ok(meanwhile, 'the other answer ran between the first read and the write');
  assert.equal(late.code, 3, late.out.join('\n'));
  assert.match(late.err.join('\n'), /nothing was recorded: decided is not final/u);
  assert.deepEqual([readTriage(r.audits).reports[REPORT].F1.decision, readTriage(r.audits).reports[REPORT].F1.doc], ['documented', 'docs/rules.md#Known gaps'], 'the final decision stands');
  assert.equal(status(t, r).json.reason, 'nothing_open');
});

test('DECISION_NEEDS names exactly the decisions decisionProblem refuses with nothing beside them', () => {
  for (const decision of DECISIONS) {
    const bare = decisionProblem({ decision, by: 'human' });
    assert.equal(Boolean(bare), decision in DECISION_NEEDS, `${decision}: ${bare}`);
    if (!(decision in DECISION_NEEDS)) continue;
    const given = { issue: { issue: 'ABC-1' }, duplicate: { url: 'https://example.com/1' }, documented: { doc: 'docs/rules.md#Known gaps' } }[decision] ?? { reason: 'why' };
    assert.equal(decisionProblem({ decision, by: 'human', ...given }), null, `${decision} with what DECISION_NEEDS names`);
  }
});

// A product-manager item holds no verdict, so decided can never release one there: answer took it with exit 0, and status
// kept the choice owed, with nothing saying why.
test('answer refuses decided on a product-manager choice, which it would leave owed, and takes the Human\'s final decision', (t) => {
  const r = repo(t);
  recorded(t, r, [], { extra: [{ source: 'product-manager', title: 'Which business an Owner of several gets in one email', kind: 'choice' }] });
  const decided = run(t, r, ['answer', '7', 'PF1', 'decided', '--by', 'human', '--reason', 'One chosen business sets it', '--doc', 'docs/product/emails.md']);
  assert.equal(decided.code, 3);
  assert.match(decided.err.join('\n'), /nothing was recorded: decided is not final/u);
  assert.equal(recordOf(r).items[0].answer, null, 'a refused answer records nothing');
  assert.deepEqual(status(t, r).json.owed.map(({ id, state }) => [id, state]), [['PF1', 'unanswered']]);
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'documented', '--by', 'human', '--doc', 'docs/product/emails.md#Stable truths']).code, 0);
  assert.equal(status(t, r).json.reason, 'nothing_open');
});

test('a product-manager item keeps its answer in the record', (t) => {
  const r = repo(t);
  recorded(t, r, [], { extra: [{ source: 'product-manager', title: 'A gap in the rules', kind: 'minor' }] });
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'defer', '--reason', 'next']).code, 0);
  const [item] = recordOf(r).items;
  assert.deepEqual([item.answer.decision, item.answer.reason, item.answer.by], ['defer', 'next', null]);
  assert.equal(status(t, r).json.reason, 'nothing_open');
  assert.equal(existsSync(path.join(r.audits, 'triage.json')), false, 'triage.json holds no product-manager item');
});

test('fix-now counts only after a re-check confirmed at a different head, and reopened makes it owed again', (t) => {
  const r = repo(t);
  recorded(t, r, [finding('F1', 'Something is broken'), finding('F2', 'A rule to decide', { owner: 'product-manager' })]);
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'fix-now']).code, 0);
  assert.equal(run(t, r, ['answer', '7', 'PF2', 'fix-now', '--by', 'human']).code, 0);
  const sameHead = run(t, r, ['recheck', '7', 'PF1', 'confirmed']);
  assert.equal(sameHead.code, 3, 'a head that has not moved confirms nothing');
  assert.match(sameHead.err.join('\n'), /different head/u);
  const later = { view: { headRefOid: LATER } };
  assert.equal(run(t, r, ['recheck', '7', 'PF1', 'confirmed', '--note', 'Now visible'], later).code, 0);
  assert.equal(run(t, r, ['recheck', '7', 'PF2', 'confirmed'], later).code, 0);
  assert.deepEqual([recordOf(r).items[0].rechecked.status, recordOf(r).items[0].rechecked.head, recordOf(r).items[0].rechecked.note], ['confirmed', LATER, 'Now visible']);
  assert.deepEqual([status(t, r, later).code, status(t, r, later).json.reason], [0, 'nothing_open']);
  assert.equal(run(t, r, ['recheck', '7', 'PF1', 'reopened'], later).code, 0);
  const reopened = status(t, r, later);
  assert.deepEqual([reopened.code, reopened.json.reason, reopened.json.owed.map(({ id }) => id)], [2, 'not_rechecked', ['PF1']]);
  assert.equal(readTriage(r.audits).reports[REPORT].F1.decision, 'fix-now', 'it keeps its decision');
  // A re-check is for a fix-now item only, and names a known word.
  const other = repo(t);
  recorded(t, other, [finding('F1', 'Something is broken')]);
  assert.equal(run(t, other, ['recheck', '7', 'PF1', 'confirmed'], later).code, 3, 'no fix-now yet');
  assert.equal(run(t, other, ['recheck', '7', 'PF1', 'maybe'], later).code, 3);
});

test('a fix whose finding still shows is accepted unfixed by its own answer, with a reason, and never by a confirmed re-check', (t) => {
  // A defect took fix-now, the only decision a session may give it, and a ruling then said the work was out of
  // mandate. `reopened` is the truthful re-check, and it sets the item back to not_rechecked, so re-checking alone
  // leads from reopened to reopened while the ready hold keeps the draft. The way on is the item's own answer.
  // process-proof: both stores, the persona triage file and the product-manager record, are read by the CLI from a real committed repository at two heads.
  const r = repo(t);
  const extra = [{ source: 'product-manager', title: 'The page never says what the number does', kind: 'defect' }];
  recorded(t, r, [finding('F1', 'Something is broken')], { extra });
  const later = { view: { headRefOid: LATER } };
  for (const id of ['PF1', 'PF2']) {
    assert.equal(run(t, r, ['answer', '7', id, 'fix-now']).code, 0);
    assert.equal(run(t, r, ['recheck', '7', id, 'reopened'], later).code, 0);
  }
  const owed = status(t, r, later);
  assert.deepEqual([owed.code, owed.json.reason, owed.json.owed.map(({ state }) => state)], [2, 'not_rechecked', ['not_rechecked', 'not_rechecked']]);
  // The loop itself: the two outcomes lead back to this state, and `status` names the way out beside them.
  assert.deepEqual(owed.json.owed.map(({ outcomes }) => outcomes), [['confirmed', 'reopened'], ['confirmed', 'reopened']]);
  assert.deepEqual(owed.json.owed.map(({ accepted }) => accepted), [
    "aidrian pr product-feedback answer 'https://github.com/acme/notes/pull/7' PF1 defer --by human --reason '<why>'",
    "aidrian pr product-feedback answer 'https://github.com/acme/notes/pull/7' PF2 defer --by human --reason '<why>'",
  ]);
  // The escape cannot be taken without its reason, on either store, and a refused answer records nothing.
  for (const id of ['PF1', 'PF2']) {
    const bare = run(t, r, ['answer', '7', id, 'defer', '--by', 'human'], later);
    assert.equal(bare.code, 3, id);
    assert.match(bare.err.join('\n'), /defer on a defect needs --reason/u);
  }
  assert.equal(readTriage(r.audits).reports[REPORT].F1.decision, 'fix-now', 'the persona item keeps its fix-now');
  assert.equal(recordOf(r).items[1].answer.decision, 'fix-now');
  // The printed command pasted before its reason is filled in is refused too: its placeholder is no reason.
  for (const { id, accepted } of owed.json.owed) {
    const pasted = accepted.replace('aidrian pr product-feedback ', '').split(' ').map((word) => word.replace(/^'(.*)'$/u, '$1'));
    const unfilled = run(t, r, pasted, later);
    assert.equal(unfilled.code, 3, id);
    assert.match(unfilled.err.join('\n'), /is a placeholder/u);
  }
  assert.equal(status(t, r, later).code, 2, 'nothing was accepted, so it is still owed');
  // With the reason, each reaches a terminal state, and `status` exits 0 with no re-check ever confirmed.
  const why = 'a quorum ruled the work out of this pull request\'s mandate';
  for (const id of ['PF1', 'PF2']) assert.equal(run(t, r, ['answer', '7', id, 'defer', '--by', 'human', '--reason', why], later).code, 0);
  const clear = status(t, r, later);
  assert.deepEqual([clear.code, clear.json.reason, clear.json.owed], [0, 'nothing_open', []]);
  // The record stays truthful: the finding still shows, and the reason says it was accepted that way.
  assert.deepEqual(recordOf(r).items.map(({ rechecked }) => rechecked.status), ['reopened', 'reopened']);
  assert.deepEqual([readTriage(r.audits).reports[REPORT].F1.decision, readTriage(r.audits).reports[REPORT].F1.reason], ['defer', why]);
  assert.deepEqual([recordOf(r).items[1].answer.decision, recordOf(r).items[1].answer.reason], ['defer', why]);
  // `items --json` carries that reason on both stores, so the comment can print it.
  assert.deepEqual(JSON.parse(run(t, r, ['items', '7', '--json'], later).out.join('\n')).items.map(({ decision, reason }) => [decision, reason]), [['defer', why], ['defer', why]]);
  // And no confirmed re-check was needed or written for either: `confirmed` would have said the fix holds.
  assert.ok(recordOf(r).items.every(({ rechecked }) => rechecked.status !== 'confirmed'));
});

test('a decision through aidrian audits record counts the same: the Human\'s answers, a session\'s on a choice does not, and the Audit inbox falls', (t) => {
  const r = repo(t);
  recorded(t, r, [finding('F1', 'A rule to decide', { owner: 'product-manager' })]);
  assert.match(auditNudge(r.audits), /1 untriaged finding/u);
  decide(r, REPORT, 'F1', { decision: 'drop', by: null, reason: 'session' });
  assert.equal(status(t, r).json.reason, 'unanswered', 'a session\'s triage decision on a choice does not count');
  decide(r, REPORT, 'F1', { decision: 'drop', by: 'human', reason: 'the Human' });
  assert.deepEqual([status(t, r).code, status(t, r).json.reason], [0, 'nothing_open']);
  assert.equal(auditNudge(r.audits), '', 'the inbox and the hold agree');
});

test('Not reached lines and doc gaps never hold', (t) => {
  const r = repo(t);
  sidecar(r, REPORT, [], { not_reached: [{ id: 'N1', text: 'A line' }], doc_gaps: [{ id: 'D1', text: 'A gap' }] });
  assert.equal(run(t, r, ['record', '7', '--report', REPORT]).code, 0);
  assert.equal(status(t, r).json.reason, 'nothing_open');
});

test('recorded_at is the time of record, unchanged by answer, recheck, and post, and the rule reads it', (t) => {
  const r = repo(t);
  const at = new Date('2026-11-03T10:00:00.000Z');
  const seams = { now: () => at };
  sidecar(r, REPORT, [finding('F1', 'A rule to decide', { owner: 'product-manager' })]);
  assert.equal(run(t, r, ['record', '7', '--report', REPORT, '--items', itemsFile(r, [{ audit_key: key(REPORT, 'F1') }])], {}, seams).code, 0);
  assert.equal(recordOf(r).recorded_at, at.toISOString());
  const unchanged = () => assert.equal(recordOf(r).recorded_at, at.toISOString());
  // The rule, against what the command wrote: an answer before the record misses, and one after it counts.
  const transcript = path.join(r.dir, 'session.jsonl');
  const question = 'Pull request #7, item PF1: what of "A rule to decide"?';
  const answered = (when) => writeFileSync(transcript, `${JSON.stringify({ type: 'user', timestamp: when, toolUseResult: { answers: { [question]: 'Fix now' } } })}\n`);
  const held = () => check('aidrian pr product-feedback answer 7 PF1 fix-now --by human', { cwd: r.dir, input: { transcript_path: transcript } });
  answered('2026-11-03T09:59:59.000Z');
  assert.match(held() ?? '', /after it was recorded/u);
  answered('2026-11-03T10:00:00.000Z');
  assert.equal(held(), null);
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'fix-now', '--by', 'human']).code, 0);
  unchanged();
  assert.equal(run(t, r, ['recheck', '7', 'PF1', 'confirmed'], { view: { headRefOid: LATER } }).code, 0);
  unchanged();
  assert.equal(run(t, r, ['post', '7', '--body-file', bodyAt(r, 'Plain words.')]).code, 0);
  unchanged();
  // A later record is a later time.
  const next = new Date('2026-11-04T10:00:00.000Z');
  assert.equal(run(t, r, NONE_FOUND, {}, { now: () => next }).code, 0);
  assert.equal(recordOf(r).recorded_at, next.toISOString());
});

const ACCESS = `# Product access

## Environments

- Staging: \`https://staging.example.org\`. Never production.
- Preview: \`*.preview.example.org\`, one per pull request.

## Before a walk

- Variables set, by name only: \`DEMO_PASSWORD\`, \`API_TOKEN\`.

## Accounts

- \`demo-manager\`, the manager role.
- Reset their data with \`npm run seed:demo\`.
`;

test('a forged word stays owed through record and a carry to a new report, until a later write replaces it', (t) => {
  const r = repo(t);
  sidecar(r, REPORT, [finding('F1', 'Hidden save button')]);
  decide(r, REPORT, 'F1', { decision: 'drop', by: 'human', reason: 'gone', at: '2026-11-03T08:00:00.000Z' });
  assert.equal(run(t, r, ['record', '7', '--report', REPORT, '--items', itemsFile(r, [{ audit_key: key(REPORT, 'F1') }])]).code, 0);
  assert.equal(status(t, r).json.reason, 'unanswered');
  const later = carryOnto(t, r, finding('F1', 'Save button is hidden'));
  const triage = readTriage(r.audits).reports[NEXT].F1;
  assert.deepEqual([triage.decision, triage.at], ['drop', '2026-11-03T08:00:00.000Z'], 'a copy keeps its time');
  assert.equal(status(t, r, later).json.reason, 'unanswered', 'the copy of a forged word is still no answer');
  // The same words at a later time are a new write, as aidrian audits record makes one.
  const cli = spawnSync(AIDRIAN, ['audits', 'record', NEXT, 'F1', 'drop', '--by', 'human', '--reason', 'gone'], { cwd: r.dir, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(readTriage(r.audits).reports[NEXT].F1.at, /^\d{4}-\d{2}-\d{2}T/u);
  assert.deepEqual([status(t, r, later).code, status(t, r, later).json.reason], [0, 'nothing_open']);
});

const CONFORMS = { verdict: { value: 'conforms', by: 'product-manager', reason: '"Save is the last step" docs/rules.md#save' } };
const FORGED = { decision: 'decided', by: 'human', reason: 'Fix it', at: '2026-11-03T08:00:00.000Z' };
const DECIDE = /^aidrian pr product-feedback answer 7 PF1 decided --by human/u;

// The verdict a forged word settled still holds: a session's fix-now exits 3 and status names the Human's decision; a
// real `decided --by human` releases it. `later` is the gh view the record is at.
function forgedStaysHeld(t, r, later = {}) {
  const forged = run(t, r, ['answer', '7', 'PF1', 'fix-now'], later);
  assert.equal(forged.code, 3, 'a session fix-now on a verdict a forged word settled');
  assert.match(forged.err.join('\n'), /not open.*decided --by human/u);
  const owed = status(t, r, later);
  assert.deepEqual([owed.code, owed.json.owed[0].state], [2, 'unanswered']);
  assert.match(owed.json.owed[0].command, DECIDE, 'status names the Human\'s decision first');
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'decided', '--by', 'human', '--reason', 'Show the save button'], later).code, 0);
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'fix-now'], later).code, 0, 'the Human\'s own decided releases the hold');
  assert.equal(status(t, r, later).json.reason, 'not_rechecked');
}

test('a decided --by human written before record adopts the key keeps a held verdict held', (t) => {
  const r = repo(t);
  sidecar(r, REPORT, [finding('F1', 'Hidden save button')]);
  decide(r, REPORT, 'F1', CONFORMS);
  decide(r, REPORT, 'F1', FORGED);
  assert.equal(readTriage(r.audits).reports[REPORT].F1.verdict.settled.at, FORGED.at, 'a settled verdict keeps the time of its word');
  assert.equal(run(t, r, ['record', '7', '--report', REPORT, '--items', itemsFile(r, [{ audit_key: key(REPORT, 'F1') }])]).code, 0);
  forgedStaysHeld(t, r);
  // A session fix-now written straight to triage.json, past answer, counts for nothing either.
  const other = repo(t);
  sidecar(other, REPORT, [finding('F1', 'Hidden save button')]);
  decide(other, REPORT, 'F1', CONFORMS);
  decide(other, REPORT, 'F1', FORGED);
  assert.equal(run(t, other, ['record', '7', '--report', REPORT, '--items', itemsFile(other, [{ audit_key: key(REPORT, 'F1') }])]).code, 0);
  decide(other, REPORT, 'F1', { decision: 'fix-now', by: null, at: '2026-11-03T09:00:00.000Z' });
  const owed = status(t, other);
  assert.deepEqual([owed.json.owed[0].state, DECIDE.test(owed.json.owed[0].command)], ['unanswered', true]);
});

test('a forged decided with no time is matched by its reason and date, and stays held', (t) => {
  const r = repo(t);
  sidecar(r, REPORT, [finding('F1', 'Hidden save button')]);
  decide(r, REPORT, 'F1', CONFORMS);
  decide(r, REPORT, 'F1', { ...FORGED, at: undefined });
  assert.equal(run(t, r, ['record', '7', '--report', REPORT, '--items', itemsFile(r, [{ audit_key: key(REPORT, 'F1') }])]).code, 0);
  forgedStaysHeld(t, r);
});

test('a forged decided --by human carried onto a new key keeps that key\'s held verdict held', (t) => {
  const r = repo(t);
  sidecar(r, REPORT, [finding('F1', 'Hidden save button')]);
  decide(r, REPORT, 'F1', FORGED);
  assert.equal(run(t, r, ['record', '7', '--report', REPORT, '--items', itemsFile(r, [{ audit_key: key(REPORT, 'F1') }])]).code, 0);
  sidecar(r, NEXT, [finding('F1', 'Save button is hidden')], { supersedes: REPORT, carried_forward: ['F1'], head: LATER });
  decide(r, NEXT, 'F1', CONFORMS);
  const later = { view: { headRefOid: LATER } };
  assert.equal(run(t, r, ['record', '7', '--report', NEXT, '--items', itemsFile(r, [{ audit_key: key(NEXT, 'F1'), carried_from: key(REPORT, 'F1') }])], later).code, 0);
  assert.equal(readTriage(r.audits).reports[NEXT].F1.verdict.settled.at, FORGED.at, 'the carry keeps the time');
  forgedStaysHeld(t, r, later);
});

// Each decision a session can write over a forged settle before record adopts the key, which leaves no `by: human` there.
const OVERWRITES = [
  ['a session fix-now', { decision: 'fix-now', by: null, at: '2026-11-03T09:00:00.000Z' }],
  ['a session defer', { decision: 'defer', by: null, reason: 'later', at: '2026-11-03T09:00:00.000Z' }],
  ['decided --by product-manager', { decision: 'decided', by: 'product-manager', reason: 'pm', at: '2026-11-03T09:00:00.000Z' }],
];

test('a settle written before record adopts the key still holds, whatever decision overwrote it before then', (t) => {
  for (const [what, overwrite] of OVERWRITES) {
    const r = repo(t);
    sidecar(r, REPORT, [finding('F1', 'Hidden save button')]);
    decide(r, REPORT, 'F1', CONFORMS);
    decide(r, REPORT, 'F1', FORGED);
    decide(r, REPORT, 'F1', overwrite);
    assert.equal(run(t, r, ['record', '7', '--report', REPORT, '--items', itemsFile(r, [{ audit_key: key(REPORT, 'F1') }])]).code, 0);
    assert.ok(!('unasked_decision' in recordOf(r).items[0]), `${what}: no human word stands under the key`);
    const later = { view: { headRefOid: LATER } };
    if (overwrite.decision === 'fix-now') {
      const recheck = run(t, r, ['recheck', '7', 'PF1', 'confirmed'], later);
      assert.equal(recheck.code, 3, `${what}: a fix-now that does not count has nothing to re-check`);
      assert.match(recheck.err.join('\n'), /decided --by human/u);
      const owed = status(t, r, later);
      assert.deepEqual([owed.code, owed.json.owed[0]?.state, DECIDE.test(owed.json.owed[0]?.command)], [2, 'unanswered', true], `${what}: a re-check clears nothing`);
    }
    forgedStaysHeld(t, r, later);
  }
});

test('a settle stays held through a carry: one copied with the item\'s decision, and one the new key held before the carry', (t) => {
  // Forged and overwritten before the first record, then copied onto the new key with the item's decision.
  for (const [what, overwrite] of OVERWRITES) {
    const r = repo(t);
    sidecar(r, REPORT, [finding('F1', 'Hidden save button')]);
    decide(r, REPORT, 'F1', CONFORMS);
    decide(r, REPORT, 'F1', FORGED);
    decide(r, REPORT, 'F1', overwrite);
    assert.equal(run(t, r, ['record', '7', '--report', REPORT, '--items', itemsFile(r, [{ audit_key: key(REPORT, 'F1') }])]).code, 0);
    const adopted = recordOf(r).items[0].adopted_at;
    const later = carryOnto(t, r, finding('F1', 'Save button is hidden'));
    assert.equal(recordOf(r).items[0].adopted_at, adopted, `${what}: the carry's copy keeps the item's time`);
    forgedStaysHeld(t, r, later);
  }
  // Forged under the new key after the first record, and overwritten before the carry adopts it.
  const r = repo(t);
  recorded(t, r, [finding('F1', 'Hidden save button')]);
  sidecar(r, NEXT, [finding('F1', 'Save button is hidden')], { supersedes: REPORT, carried_forward: ['F1'], head: LATER });
  decide(r, NEXT, 'F1', CONFORMS);
  decide(r, NEXT, 'F1', { ...FORGED, at: new Date(Date.now() + 1000).toISOString() });
  decide(r, NEXT, 'F1', OVERWRITES[0][1]);
  const later = { view: { headRefOid: LATER } };
  const carried = run(t, r, ['record', '7', '--report', NEXT, '--items', itemsFile(r, [{ audit_key: key(NEXT, 'F1'), carried_from: key(REPORT, 'F1') }])], later, { now: () => new Date(Date.now() + 2000) });
  assert.equal(carried.code, 0, carried.err.join('\n'));
  forgedStaysHeld(t, r, later);
});

test('the Human\'s own decided through answer releases a held verdict, carried, at the same millisecond, and with the reason of a word found', (t) => {
  // Given after adoption, then copied by a carry onto a key with its own verdict: the copy is that answer.
  const r = repo(t);
  sidecar(r, REPORT, [finding('F1', 'Hidden save button')]);
  decide(r, REPORT, 'F1', CONFORMS);
  assert.equal(run(t, r, ['record', '7', '--report', REPORT, '--items', itemsFile(r, [{ audit_key: key(REPORT, 'F1') }])]).code, 0);
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'decided', '--by', 'human', '--reason', 'Show the save button']).code, 0);
  sidecar(r, NEXT, [finding('F1', 'Save button is hidden')], { supersedes: REPORT, carried_forward: ['F1'], head: LATER });
  decide(r, NEXT, 'F1', CONFORMS);
  const later = { view: { headRefOid: LATER } };
  assert.equal(run(t, r, ['record', '7', '--report', NEXT, '--items', itemsFile(r, [{ audit_key: key(NEXT, 'F1'), carried_from: key(REPORT, 'F1') }])], later).code, 0);
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'fix-now'], later).code, 0, 'the carried answer is the Human\'s');
  // Recorded and answered at the same millisecond: the answer still comes after.
  const same = repo(t);
  sidecar(same, REPORT, [finding('F1', 'Hidden save button')]);
  decide(same, REPORT, 'F1', CONFORMS);
  const frozen = { now: () => new Date('2026-11-05T10:00:00.000Z') };
  assert.equal(run(t, same, ['record', '7', '--report', REPORT, '--items', itemsFile(same, [{ audit_key: key(REPORT, 'F1') }])], {}, frozen).code, 0);
  assert.equal(run(t, same, ['answer', '7', 'PF1', 'decided', '--by', 'human', '--reason', 'Show it'], {}, frozen).code, 0);
  assert.equal(readTriage(same.audits).reports[REPORT].F1.verdict.settled.at, '2026-11-05T10:00:00.001Z');
  assert.equal(run(t, same, ['answer', '7', 'PF1', 'fix-now'], {}, frozen).code, 0);
  // A word with no time found under the key; the Human gives the same reason on the same day, through answer.
  const legacy = repo(t);
  sidecar(legacy, REPORT, [finding('F1', 'Hidden save button')]);
  decide(legacy, REPORT, 'F1', CONFORMS);
  decide(legacy, REPORT, 'F1', { ...FORGED, at: undefined, date: today() });
  assert.equal(run(t, legacy, ['record', '7', '--report', REPORT, '--items', itemsFile(legacy, [{ audit_key: key(REPORT, 'F1') }])]).code, 0);
  assert.equal(run(t, legacy, ['answer', '7', 'PF1', 'fix-now']).code, 3);
  assert.equal(run(t, legacy, ['answer', '7', 'PF1', 'decided', '--by', 'human', '--reason', 'Fix it']).code, 0);
  assert.equal(run(t, legacy, ['answer', '7', 'PF1', 'fix-now']).code, 0, 'the Human\'s own word, with its time');
});

test('a session\'s decision under a key is not counted as unasked', (t) => {
  const r = repo(t);
  sidecar(r, REPORT, [finding('F1', 'Hidden save button')]);
  decide(r, REPORT, 'F1', { decision: 'fix-now', by: null });
  assert.equal(run(t, r, ['record', '7', '--report', REPORT, '--items', itemsFile(r, [{ audit_key: key(REPORT, 'F1') }])]).code, 0);
  assert.ok(!('unasked_decision' in recordOf(r).items[0]));
  assert.equal(status(t, r).json.reason, 'not_rechecked', 'it counts as what it is: a fix waiting for its re-check');
});

test('status exits 3 once on, when a branch\'s file list is a review.visual its checks dropped', (t) => {
  const r = repo(t);
  const text = (visual, feedback = { auto: true }) => JSON.stringify({ version: 1, state: { dir: 'state' }, review: { productFeedback: feedback, visual } });
  const good = { platform: 'web', viewports: [1024], targets: [{ files: ['src/**'], routes: ['/'] }] };
  for (const [what, visual] of [
    ['empty viewports', { ...good, viewports: [] }],
    ['a route with no slash', { ...good, targets: [{ files: ['src/**'], routes: ['home'] }] }],
    ['an unknown key', { ...good, stray: 1 }],
    ['a string', 'web'],
  ]) {
    const result = status(t, r, { files: { [MAIN_FILE]: text(visual) } });
    assert.equal(result.code, 3, what);
    assert.match(result.err.join('\n'), /review\.visual on main/u, what);
  }
  const brokenBase = status(t, r, { ...ON_RELEASE, files: { [MAIN_FILE]: configText({ auto: true, files: ['docs/**'] }), [BASE_FILE]: text({ ...good, viewports: [] }) } });
  assert.equal(brokenBase.code, 3, 'a base whose broken visual covered src/** beside a default branch listing docs/**');
  assert.match(brokenBase.err.join('\n'), /review\.visual on release/u);
  // What stays readable: the feature off, no key at all, no visual, one set to null, and a branch with files set.
  const off = (visual) => JSON.stringify({ version: 1, state: { dir: 'state' }, review: { productFeedback: { auto: false }, visual } });
  assert.deepEqual([status(t, r, { files: { [MAIN_FILE]: off('web') } }).code, status(t, r, { files: { [MAIN_FILE]: off('web') } }).json.reason], [0, 'off']);
  assert.equal(status(t, r, { files: { [MAIN_FILE]: JSON.stringify({ version: 1, review: { visual: 'web' } }) } }).json.reason, 'off', 'the feedback key absent');
  assert.equal(status(t, r, { files: { [MAIN_FILE]: text(null) } }).json.reason, 'no_file_lists');
  assert.equal(status(t, r, { files: { [MAIN_FILE]: text('web', ON) } }).json.reason, 'not_run', 'a branch with files set');
});

test('status reads .aidrian.json strictly on each branch; auto-merge keeps its lenient read', (t) => {
  const r = repo(t);
  const override = 'acme/notes@main:.aidrian.json';
  const onRelease = 'acme/notes@release:.aidrian.json';
  for (const [what, text, pattern] of [
    ['does not parse', '{ not json', /invalid JSON/u],
    ['no object', '["x"]', /"dir"/u],
    ['no folder', '{}', /"dir"/u],
    ['outside the project', JSON.stringify({ dir: '../x' }), /"dir"/u],
    ['a folder with no config', JSON.stringify({ dir: 'tools' }), /holds no config\.json/u],
  ]) {
    const main = status(t, r, { files: { [MAIN_FILE]: configText(), [override]: text } });
    assert.equal(main.code, 3, what);
    assert.match(main.err.join('\n'), pattern, what);
    assert.match(main.err.join('\n'), /on main/u, what);
    const base = status(t, r, { ...ON_RELEASE, files: { [MAIN_FILE]: configText(), [onRelease]: text } });
    assert.equal(base.code, 3, what);
    assert.match(base.err.join('\n'), /on release/u, what);
  }
  // An override that names a folder with a config is read from there, and no override is the default folder.
  const moved = status(t, r, { files: { [override]: JSON.stringify({ dir: 'tools' }), 'acme/notes@main:tools/config.json': configText() } });
  assert.deepEqual([moved.code, moved.json.reason], [2, 'not_run']);
  assert.equal(status(t, r).json.reason, 'not_run');
  // The lenient read: a broken override falls back to the default folder.
  const read = (name) => ({ '.aidrian.json': '{ not json', '.aidrian/config.json': configText({ auto: true }) }[name] ?? null);
  assert.equal(configPathIn(read), '.aidrian/config.json');
  assert.throws(() => strictConfigPathIn(read), /invalid JSON/u);
});

test('accessTerms reads the hosts, the accounts, and the variables a product-access doc names', () => {
  const terms = accessTerms(ACCESS);
  assert.ok(terms.hosts.includes('staging.example.org'));
  assert.ok(terms.hosts.includes('*.preview.example.org'));
  assert.deepEqual(terms.accounts, ['demo-manager']);
  assert.deepEqual(terms.variables.sort(), ['API_TOKEN', 'DEMO_PASSWORD']);
});

test('post refuses each kind of match, naming the kind and never the value, and writes nothing', (t) => {
  const r = repo(t);
  recorded(t, r, []);
  const secret = 'hunter2-long-value';
  const env = { DEMO_PASSWORD: secret };
  const someone = ['', 'Users', 'someone', 'shot.png'].join('/');
  const bodies = [
    [`see ${path.join(homedir(), 'notes.txt')}`, /home|local path/u],
    [`see ${path.join(r.state, 'audits/report.md')}`, /state folder/u],
    [`see ${someone}`, /local path/u],
    ['see /tmp/shot.png', /local path/u],
    ['open http://localhost:3000/floor', /localhost/u],
    ['open http://127.0.0.1:3000/floor', /localhost/u],
    ['at https://staging.example.org/a', /host/u],
    ['at https://pr-12.preview.example.org/a', /host/u],
    ['as demo-manager on staging', /account/u],
    [`it says ${secret} there`, /variable/u],
    ['mail person@example.com', /email/u],
    [`a ghp_${'a'.repeat(36)} token`, /secret/u],
    [`a github_pat_${'a'.repeat(30)} token`, /secret/u],
    [`a sk-ant-${'a'.repeat(30)} key`, /secret/u],
    [`a AKIA${'A'.repeat(16)} key`, /secret/u],
    [`a eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.${'a'.repeat(20)} token`, /secret/u],
    ['-----BEGIN OPENSSH PRIVATE KEY-----', /secret/u],
    [`in ${REPORT}`, /report/u],
    ['in floor-manager-2026-11-03/screenshot-24.jpg', /report/u],
  ];
  for (const [body, kind] of bodies) {
    const before = readFileSync(r.file, 'utf8');
    const result = run(t, r, ['post', '7', '--body-file', bodyAt(r, body)], {}, { access: () => [ACCESS], env });
    assert.equal(result.code, 3, body);
    const said = result.err.join('\n');
    assert.match(said, kind, body);
    assert.ok(!said.includes(secret) && !said.includes('person@') && !said.includes('demo-manager') && !said.includes('staging.example'), `the value is never named: ${said}`);
    assert.deepEqual(result.writes, [], body);
    assert.equal(readFileSync(r.file, 'utf8'), before, 'a refused post leaves the record');
  }
});

test('post reads its body only from a real file in the state folder\'s tmp, and says so without the content', (t) => {
  const r = repo(t);
  recorded(t, r, []);
  const outside = path.join(r.dir, 'body.md');
  writeFileSync(outside, 'Words nobody should repeat.');
  const refuses = (file) => {
    const result = run(t, r, ['post', '7', '--body-file', file]);
    assert.equal(result.code, 3, file);
    assert.match(result.err.join('\n'), /--body-file must be a file inside/u);
    assert.ok(!result.err.join('\n').includes('nobody should repeat'));
    assert.deepEqual(result.writes, []);
  };
  refuses(outside);
  const link = path.join(r.state, 'tmp/link.md');
  symlinkSync(outside, link);
  refuses(link);
  refuses(path.join(r.state, 'tmp'));
  refuses(path.join(r.state, 'tmp/missing.md'));
  refuses(path.join(r.state, 'tmp/../../body.md'));
  assert.equal(run(t, r, ['post', '7', '--body-file', bodyAt(r, 'Fine words.')]).code, 0);
});

test('post refuses a path in the checkout: the project root, and the repository root above it', (t) => {
  const r = repo(t, { below: 'app' });
  const files = { 'acme/notes@main:app/.aidrian/config.json': configText() };
  recorded(t, r, [], { options: { files } });
  for (const named of [path.join(r.dir, 'src/page.js'), path.join(r.top, 'README.md')]) {
    const result = run(t, r, ['post', '7', '--body-file', bodyAt(r, `see ${named}`)], { files });
    assert.equal(result.code, 3, named);
    assert.match(result.err.join('\n'), /a path in the checkout/u);
  }
  const context = { home: '/nowhere/home', state: '/nowhere/state', roots: ['/nowhere/checkout'], terms: { hosts: [], accounts: [], variables: [] }, env: {} };
  assert.equal(refusedKind('see /nowhere/checkout/page.js', context), 'a path in the checkout');
  assert.equal(refusedKind('see /nowhere/page.js', context), null);
});

const CLEAN = { home: '/nowhere/home', state: '/nowhere/state', roots: [], terms: { hosts: [], accounts: [], variables: [] }, env: {} };

test('refusedKind passes ordinary text: routes, words like task-based, and a URL path', () => {
  for (const body of [
    'The /settings/team route hides save.',
    'a task-based risk-free view',
    'see https://github.com/acme/notes/pull/7/home/x',
    'https://home/x and https://app/x and https://tmp/x',
    'the file: it holds nothing',
    'the /app/bookings page, the /data/exports list, and the /run/history tab',
    'a version v10.1.2.3 and 172.32.0.1',
    '.aidrian.local.json is a file name',
    '100% of the time, 5%2 rounds',
  ]) {
    assert.equal(refusedKind(body, CLEAN), null, body);
  }
  assert.equal(refusedKind('x', { ...CLEAN, terms: { ...CLEAN.terms, variables: ['ONE'] }, env: { ONE: '1' } }), null, 'a value too short to tell apart');
});

test('refusedKind names local paths in every spelling, and on the copy a reader may decode', () => {
  const zed = ['', 'Users', 'zed', 'x'].join('/');
  const home = ['', 'home', 'zed'].join('/');
  const local = [
    `path:${zed}`, `(${zed})`, 'file:/etc/passwd', 'file:///tmp/x', 'FILE', `/${home}`, `/c${zed}`, '/cygdrive/c/x', '\\\\server\\share', '\\Users\\zed',
    '/github/workspace/x', '/__w/x/y', '/builds/x', '/nix/store/x', '/proc/1', '/dev/shm/x', 'C:\\x', 'c:/x', 'dir=/tmp/x', '/opt/x', '/var/log/x',
    '&#47;tmp&#47;x', '&#x2f;tmp&#x2f;x', '%2Ftmp%2Fx', '/t\u200bmp/x',
  ].filter((each) => each !== 'FILE');
  for (const body of local) assert.equal(refusedKind(`see ${body}`, CLEAN), 'an absolute local path', body);
  for (const body of ['~/x', '~\\x', '$HOME/x', '${HOME}/x', '%USERPROFILE%\\x', '%userprofile%\\x']) {
    assert.equal(refusedKind(`see ${body}`, CLEAN), 'a path in the home folder', body);
  }
});

test('refusedKind names loopback and private hosts, and a named host\'s subdomains and templated labels', () => {
  for (const body of ['localhost', 'http://localhost:3000', '[::1]:3000', '127.0.0.2', '127.1.2.3', 'foo.localhost', 'host.docker.internal', 'printer.local', 'printer.local.', '10.1.2.3', '172.16.0.1', '172.31.255.1', '192.168.1.1', '0.0.0.0', '127.1', '127.0.1', '169.254.169.254', '169.254.1', 'local\u200bhost', '&#x6c;ocalhost', 'http%3A%2F%2Flocalhost']) {
    assert.equal(refusedKind(`see ${body} now`, CLEAN), 'localhost or a private network address', body);
  }
  const named = { ...CLEAN, terms: { hosts: ['staging.example.org', '*.preview.example.org'], accounts: [], variables: [] } };
  for (const body of ['staging.example.org', 'eu.staging.example.org', '{env}.staging.example.org', 'pr-12.preview.example.org', 'pr-{n}.preview.example.org', '<pr>.preview.example.org', '$PR.preview.example.org', 'preview.example.org', 'STAGING.example.org']) {
    assert.equal(refusedKind(`see ${body} now`, named), 'a host product-access names', body);
  }
  assert.equal(refusedKind('see notstaging.example.org and x-staging.example.org', named), null);
  // A templated first label in the doc is a pattern label.
  for (const host of ['<pr>.apps.example.net', '{pr}.apps.example.net', '{{pr}}.apps.example.net', 'pr-*.apps.example.net', 'pr-<n>.apps.example.net']) {
    const templated = { ...CLEAN, terms: { hosts: [host], accounts: [], variables: [] } };
    const expected = host.startsWith('pr-') ? 'pr-12.apps.example.net' : 'anything.apps.example.net';
    assert.equal(refusedKind(`see ${expected} now`, templated), 'a host product-access names', host);
    assert.equal(refusedKind('see apps.example.org now', templated), null, host);
  }
  assert.equal(refusedKind('see review-12.apps.example.net now', { ...CLEAN, terms: { hosts: ['pr-*.apps.example.net'], accounts: [], variables: [] } }), null, 'the literal part still counts');
  assert.ok(accessTerms('## Environments\n\n- Preview: `pr-*.apps.example.net`.\n- Staging: https://{tenant}.example.net/x\n').hosts.includes('pr-*.apps.example.net'));
  assert.ok(accessTerms('## Environments\n\n- Staging: https://{tenant}.example.net/x\n').hosts.includes('{tenant}.example.net'));
  assert.equal(refusedKind('mail person&commat;example.com', CLEAN), 'an email address', 'a named entity decodes too');
});

test('refusedKind names every secret shape, at the start of a word or after a separator', () => {
  const secrets = [
    `ghp_${'a'.repeat(36)}`, `gho_${'a'.repeat(36)}`, `ghu_${'a'.repeat(36)}`, `ghs_${'a'.repeat(36)}`, `ghr_${'a'.repeat(36)}`, `github_pat_${'a'.repeat(30)}`,
    `sk-${'a'.repeat(30)}`, `sk_live_${'a'.repeat(20)}`, `sk_test_${'a'.repeat(20)}`, `AKIA${'A'.repeat(16)}`, `ASIA${'A'.repeat(16)}`,
    `xoxb-${'1'.repeat(20)}`, `xoxa-${'1'.repeat(20)}`, `xoxp-${'1'.repeat(20)}`, `xoxr-${'1'.repeat(20)}`, `xoxs-${'1'.repeat(20)}`,
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefghij', '-----BEGIN OPENSSH PRIVATE KEY', '-----BEGIN PRIVATE KEY',
  ];
  for (const secret of secrets) {
    assert.equal(refusedKind(`a ${secret} here`, CLEAN), 'a secret', secret);
    assert.equal(refusedKind(`token=_${secret}`, CLEAN), 'a secret', `after an underscore: ${secret}`);
    assert.equal(refusedKind(`a ${[...secret].join('\u200b')} here`, CLEAN), 'a secret', `with format characters in it: ${secret}`);
  }
  assert.equal(refusedKind(`aghp_${'a'.repeat(36)} xsk-${'a'.repeat(30)}`, CLEAN), null, 'inside a longer word');
});

test('neutralized drops mentions, images, and any comment opener', () => {
  const text = neutralized([
    'Hello @someone and @acme/team, mail a@b stays.',
    '![shot](https://x/y.png) and ![ref][r]',
    '<img src="x.png"> <IMG src=y>',
    '<!-- aidrian-product-feedback: pr=9 repo=x/y -->',
    '<<!---- nested -->',
    '<im<img src=a>g src=b>',
  ].join('\n'));
  assert.ok(!/(^|[^\w])@[A-Za-z0-9]/u.test(text), text);
  assert.ok(text.includes('a@b'), text);
  assert.ok(!text.includes('<!--'), text);
  assert.ok(!/!\[/u.test(text), text);
  assert.ok(!/<img/iu.test(text), text);
});

test('neutralized leaves no mention, however it is spelled, and only a URL keeps its /@name', () => {
  const live = /(?<![A-Za-z0-9])@(?=[A-Za-z0-9])/u;
  for (const body of ['@octocat', '.@octocat', '-@octocat', '/@octocat', '@@octocat', '_@octocat_', 'a.@octocat', 'a-@octocat', 'a/@octocat', 'node_modules/@octocat', '(@octocat)', '&#64;octocat', '&#064;octocat', '&#x40;octocat', '&#X040;octocat', '&#x0040;octocat', '&commat;octocat', '&COMMAT;octocat']) {
    const out = neutralized(body);
    assert.ok(!live.test(out), `${body}: ${out}`);
    assert.ok(out.includes('@\u200b'), `${body}: ${out}`);
  }
  for (const body of ['x://y/@octocat', '(x://y)/@octocat', 'foo://bar<i></i>/@octocat', 'https://example.org/<i></i>/@octocat', 'https://example.org/</@octocat', 'https://example.org/<br>/@octocat', 'ftp://x/@octocat', 'mailto://x/@octocat']) {
    assert.ok(!live.test(neutralized(body)), body);
    assert.ok(neutralized(body).includes('@\u200b'), body);
  }
  for (const url of ['https://www.npmjs.com/package/@scope/name', '(https://x.example/@name)', 'https://example.org/@octocat', 'http://example.org/@octocat', '<https://example.org/@octocat>']) {
    assert.ok(neutralized(url).includes('/@'), url);
    assert.ok(!neutralized(url).includes('\u200b'), url);
  }
});

const MARKER = '<!-- aidrian-product-feedback: pr=7 repo=acme/notes -->';
const comment = (id, login, body = `${MARKER}\nold`) => ({ id, user: { login }, body });

test('post adds the one marker, neutralizes the body, posts new, and stores the id; nothing is read back', (t) => {
  const r = repo(t);
  recorded(t, r, []);
  const result = run(t, r, ['post', '7', '--body-file', bodyAt(r, 'Hi @someone\n![a](b)\n<!-- aidrian-product-feedback: pr=9 repo=x/y -->\n')]);
  assert.equal(result.code, 0, result.err.join('\n'));
  assert.deepEqual(result.writes.map(({ method, route }) => [method, route]), [['POST', 'repos/acme/notes/issues/7/comments']]);
  const [{ body }] = result.writes;
  assert.ok(body.startsWith(`${MARKER}\n`));
  assert.equal(body.split('<!--').length, 2, 'one marker, the one it adds');
  assert.ok(!body.includes('@someone') && !body.includes('![a]'));
  assert.equal(recordOf(r).comment_id, 901);
  assert.equal(recordOf(r).items.length, 0);
});

test('post edits the record\'s comment only when the gh user wrote it and it opens with the marker, else the last marked comment by the gh user, else posts new', (t) => {
  const r = repo(t);
  recorded(t, r, []);
  const file = bodyAt(r, 'Update');
  const post = (options) => run(t, r, ['post', '7', '--body-file', file], options);
  rewrite(r, (value) => { value.comment_id = 11; });
  // The record's comment, confirmed by a read.
  const own = post({ single: { 11: comment(11, 'Adrian') } });
  assert.deepEqual(own.writes.map(({ method, route }) => [method, route]), [['PATCH', 'repos/acme/notes/issues/comments/11']]);
  // Another member's comment under the record's id: not edited, falls to the gh user's own marked comment.
  rewrite(r, (value) => { value.comment_id = 11; });
  const member = post({ single: { 11: comment(11, 'teammate') }, comments: [comment(21, 'adrian'), comment(22, 'adrian', 'no marker'), comment(23, 'adrian')] });
  assert.deepEqual(member.writes.map(({ route }) => route), ['repos/acme/notes/issues/comments/23'], 'the last marked comment by the gh user');
  assert.equal(recordOf(r).comment_id, 23);
  // The record's comment lost its marker: not edited.
  rewrite(r, (value) => { value.comment_id = 11; });
  assert.deepEqual(post({ single: { 11: comment(11, 'adrian', 'edited away') } }).writes.map(({ method }) => method), ['POST']);
  // A deleted comment: a 404 on the read, then the list, then a new post.
  rewrite(r, (value) => { value.comment_id = 11; });
  assert.deepEqual(post({}).writes.map(({ method }) => method), ['POST']);
  // An outsider's marker and another member's marker are both ignored.
  rewrite(r, (value) => { value.comment_id = null; });
  const others = post({ comments: [comment(31, 'outsider'), comment(32, 'teammate')] });
  assert.deepEqual([others.writes.map(({ method }) => method), recordOf(r).comment_id], [['POST'], 901]);
  // A comment id that is no number never reaches a route.
  rewrite(r, (value) => { value.comment_id = '../../x'; });
  assert.deepEqual(post({}).writes.map(({ method }) => method), ['POST']);
});

test('a comment the gh user wrote by hand, with the marker in a fence or a quote, is left alone', (t) => {
  const r = repo(t);
  recorded(t, r, []);
  const file = bodyAt(r, 'Update');
  for (const body of [`Like this:\n\n\`\`\`\n${MARKER}\n\`\`\`\n`, `> ${MARKER}\n`, MARKER, `\n${MARKER}\nold`]) {
    rewrite(r, (value) => { value.comment_id = 11; });
    const result = run(t, r, ['post', '7', '--body-file', file], { single: { 11: comment(11, 'adrian', body) }, comments: [comment(11, 'adrian', body)] });
    assert.deepEqual(result.writes.map(({ method }) => method), ['POST'], JSON.stringify(body));
  }
});

test('a failed post leaves the record and reports the failure', (t) => {
  const r = repo(t);
  recorded(t, r, []);
  const file = bodyAt(r, 'Update');
  const before = readFileSync(r.file, 'utf8');
  const failed = run(t, r, ['post', '7', '--body-file', file], { failWrite: true });
  assert.equal(failed.code, 3);
  assert.match(failed.err.join('\n'), /HTTP 500/u);
  assert.equal(readFileSync(r.file, 'utf8'), before);
  const noId = run(t, r, ['post', '7', '--body-file', file], { noId: true });
  assert.equal(noId.code, 3, 'a write that returns no comment id');
  assert.match(noId.err.join('\n'), /no comment id/u);
  assert.equal(readFileSync(r.file, 'utf8'), before);
  rewrite(r, (value) => { value.comment_id = 11; });
  const unread = run(t, r, ['post', '7', '--body-file', file], { singleFails: true });
  assert.equal(unread.code, 3, 'a failed comment read is not a 404');
  assert.match(unread.err.join('\n'), /HTTP 502/u);
  assert.deepEqual(unread.writes, [], 'it never falls through to a new post');
  const none = repo(t);
  assert.equal(run(t, none, ['post', '7', '--body-file', bodyAt(none, 'Update')]).code, 3, 'no record to keep the comment on');
});

test('the record path stays inside the state folder', (t) => {
  const r = repo(t);
  // gh's URL is held to the same allowlist as an argument: a name of dots reads as no repository at all.
  const dots = run(t, r, NONE_FOUND, { view: { url: 'https://github.com/../../pull/7' } });
  assert.equal(dots.code, 3);
  assert.ok(!existsSync(path.join(r.state, 'product-feedback')), 'nothing was written');
});

test('aidrian pr product-feedback runs through the command line, and aidrian check names auto with no file list', (t) => {
  const r = repo(t, { config: JSON.stringify({ version: 1, review: { productFeedback: { auto: true } } }) });
  const usage = spawnSync(AIDRIAN, ['pr', 'product-feedback'], { cwd: r.dir, encoding: 'utf8' });
  assert.equal(usage.status, 3);
  assert.match(usage.stderr, /product-feedback status PR/u);
  const checked = spawnSync(AIDRIAN, ['check'], { cwd: r.dir, encoding: 'utf8' });
  assert.equal(checked.status, 1);
  assert.match(checked.stderr, /"review\.productFeedback\.auto" is true, and neither/u);
});

const INDEX = (docs, dir = 'personas') => JSON.stringify({ dir, description: 'How a session reaches the product.', docs });
const ACCESS_ENTRY = { 'product-access.md': { summary: 'How a session reaches the product.', tags: ['personas'] } };

// A project with one knowledge index and one doc, ready to post.
function indexed(t, index, doc = 'product-access.md') {
  const r = repo(t);
  mkdirSync(path.join(r.dir, '.aidrian/knowledge'));
  mkdirSync(path.join(r.dir, 'personas'));
  writeFileSync(path.join(r.dir, '.aidrian/knowledge/product.json'), index);
  if (doc) writeFileSync(path.join(r.dir, 'personas', doc), ACCESS);
  recorded(t, r, []);
  return r;
}
const postWithIndex = (t, r, body) => run(t, r, ['post', '7', '--body-file', bodyAt(r, body)], {}, { access: undefined });

test('post reads the product-access doc the project indexes', (t) => {
  const r = indexed(t, INDEX(ACCESS_ENTRY));
  const refused = postWithIndex(t, r, 'see https://staging.example.org/x');
  assert.equal(refused.code, 3, refused.err.join('\n'));
  assert.match(refused.err.join('\n'), /a host product-access names/u);
  assert.deepEqual(refused.writes, []);
  assert.equal(postWithIndex(t, r, 'Nothing local.').code, 0);
});

test('post exits 3 on a knowledge error that names an index file, and a project with no such doc still posts', (t) => {
  const broken = [
    ['an index that does not parse', '{ not json', 'product-access.md'],
    ['a doc the index lists and the folder lacks', INDEX(ACCESS_ENTRY), null],
    ['a tag dropped by a bad entry', INDEX({ 'product-access.md': { summary: 'How a session reaches the product.', tags: 'personas' } }), 'product-access.md'],
    ['a folder that is gone', INDEX(ACCESS_ENTRY, 'gone'), 'product-access.md'],
  ];
  for (const [what, index, doc] of broken) {
    const r = indexed(t, index, doc);
    const result = postWithIndex(t, r, 'Nothing local.');
    assert.equal(result.code, 3, what);
    assert.match(result.err.join('\n'), /knowledge\/product\.json/u, what);
    assert.deepEqual(result.writes, [], what);
  }
  const other = indexed(t, INDEX({ 'floor-manager.md': { summary: 'The person who runs the floor.', tags: ['product'] } }), 'floor-manager.md');
  assert.equal(postWithIndex(t, other, 'Nothing local.').code, 0, 'an index with no such doc');
  const none = repo(t);
  recorded(t, none, []);
  assert.equal(postWithIndex(t, none, 'Nothing local.').code, 0, 'no knowledge folder at all');
});

test('items lists every item and where it stands, whatever auto says, and no record reads recorded false', (t) => {
  const r = repo(t, { config: configText({ auto: false }) });
  const none = run(t, r, ['items', '7', '--json']);
  assert.equal(none.code, 0, none.err.join('\n'));
  assert.deepEqual(JSON.parse(none.out.join('\n')), { pr: 7, repo: 'acme/notes', head: HEAD, recorded: false, recorded_head: null, stale_read: false, limited: null, report: null, comment_id: null, human_answer: 'session', items: [] });
  recorded(t, r, [finding('F1', 'Something is broken'), finding('F2', 'A rule to decide', { owner: 'product-manager' })],
    { extra: [{ source: 'product-manager', title: 'The guest is told nothing', kind: 'minor' }] });
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'fix-now']).code, 0);
  const later = { view: { headRefOid: LATER } };
  const listed = run(t, r, ['items', '7', '--json'], later);
  assert.equal(listed.code, 0, listed.err.join('\n'));
  const json = JSON.parse(listed.out.join('\n'));
  assert.deepEqual([json.recorded, json.report, json.head, json.recorded_head, json.limited], [true, REPORT, LATER, HEAD, false]);
  assert.deepEqual(json.items.map(({ id, kind, source, state, decision, found_at }) => [id, kind, source, state, decision, found_at]), [
    ['PF1', 'defect', 'persona', 'not_rechecked', 'fix-now', HEAD],
    ['PF2', 'choice', 'persona', 'unanswered', null, HEAD],
    ['PF3', 'minor', 'product-manager', 'unanswered', null, HEAD],
  ]);
  // A fix's re-check command holds a placeholder too, and its two outcomes are listed apart.
  assert.equal(json.items[0].command, 'aidrian pr product-feedback recheck 7 PF1 <outcome>');
  assert.deepEqual([json.items[0].outcomes, json.items[1].outcomes, json.items[2].outcomes], [['confirmed', 'reopened'], null, null]);
  assert.ok(json.items.every(({ command }) => !command.includes('|')), 'no command joins its values with |, which a shell runs as a pipeline');
  // A choice's command holds a placeholder, which a shell never runs as a pipeline, and its final decisions are listed
  // apart, each with what it needs, never decided.
  assert.equal(json.items[1].command, 'aidrian pr product-feedback answer 7 PF2 <decision> --by human');
  assert.deepEqual(json.items[1].decisions, [
    { decision: 'issue', needs: '--issue <key> or --url <url>' },
    { decision: 'fix-now', needs: null },
    { decision: 'duplicate', needs: '--issue <key> or --url <url>' },
    { decision: 'drop', needs: "--reason '<why>'" },
    { decision: 'defer', needs: "--reason '<why>'" },
    { decision: 'documented', needs: "--doc '<path#section>'" },
  ]);
  assert.deepEqual([json.items[0].decisions, json.items[2].decisions], [null, null], 'only a choice lists decisions');
  const owedText = run(t, r, ['status', '7'], { ...later, files: { [MAIN_FILE]: configText() } }).out;
  assert.ok(owedText.includes("  <decision>: issue (--issue <key> or --url <url>), fix-now, duplicate (--issue <key> or --url <url>), drop (--reason '<why>'), defer (--reason '<why>'), documented (--doc '<path#section>')"), owedText.join('\n'));
  assert.ok(owedText.includes('  <outcome>: confirmed, reopened'), owedText.join('\n'));
  // Beside the two outcomes, the way on for a finding that keeps showing and is not going to be built here.
  assert.ok(owedText.includes("  or, when it still shows and the Human or a dispatched product manager rules it deliberately not fixed here, never the session on its own: aidrian pr product-feedback answer 'https://github.com/acme/notes/pull/7' PF1 defer --by human --reason '<why>'"), owedText.join('\n'));
  // The ready hold's deny names the same values beside each command, so a session that relays it asks for a decision's value.
  const fake = fakeGh({ view: { headRefOid: LATER } });
  const forge = (cwd, options) => createGithubForge({ ...options, cwd, run: (args) => fake.gh(args) });
  const denied = readyCheck('gh pr ready 7', { cwd: r.dir, env: {}, now: () => 0, forge, unattendedMark: () => null }) ?? '';
  assert.ok(denied.includes('"Something is broken": `aidrian pr product-feedback recheck 7 PF1 <outcome>`, with <outcome>: confirmed, reopened, or, when it still shows and the Human or a dispatched product manager rules it deliberately not fixed here, never the session on its own: aidrian pr product-feedback answer \'https://github.com/acme/notes/pull/7\' PF1 defer --by human --reason \'<why>\''), denied);
  assert.ok(denied.includes("\"A rule to decide\": `aidrian pr product-feedback answer 7 PF2 <decision> --by human`, with <decision>: issue (--issue <key> or --url <url>), fix-now, duplicate (--issue <key> or --url <url>), drop (--reason '<why>'), defer (--reason '<why>'), documented (--doc '<path#section>')"), denied);
  // The text output names each item by its title, for a person.
  const text = run(t, r, ['items', '7'], later);
  assert.deepEqual(text.out, ['- "Something is broken", defect: not_rechecked', '- "A rule to decide", choice: unanswered', '- "The guest is told nothing", minor: unanswered']);
  assert.equal(status(t, r, { ...later, files: { [MAIN_FILE]: configText({ auto: false }) } }).json.reason, 'off', 'items reads the record; status still says off');
  // An answered item needs no command, and lists neither decisions nor outcomes, each null as the docs say.
  assert.equal(run(t, r, ['answer', '7', 'PF3', 'defer', '--reason', 'later'], later).code, 0);
  const answered = JSON.parse(run(t, r, ['items', '7', '--json'], later).out.join('\n')).items[2];
  assert.deepEqual([answered.state, answered.command, answered.decisions, answered.outcomes], ['answered', null, null, null]);
});

test('items prints for each open item a question and labels that record on the first ask, and commands the Human\'s own shell runs', (t) => {
  // process-proof: each command `items` prints must find this checkout's own state folder and write its answer there.
  const r = repo(t);
  const at = new Date('2026-11-03T10:00:00.000Z').toISOString();
  recorded(t, r, [finding('F1', 'The page says "Save your work" and "No table"'), finding('F2', 'No table', { owner: 'product-manager' })],
    { extra: [{ source: 'product-manager', title: 'Who may cancel', kind: 'choice' }, { source: 'product-manager', title: 'A wider margin', kind: 'minor' }] });
  rewrite(r, (value) => { value.recorded_at = at; });
  const listed = () => JSON.parse(run(t, r, ['items', '7', '--json']).out.join('\n')).items;
  const [quoted, , plain] = listed();
  assert.equal(quoted.ask.question, 'Pull request #7, item PF1: what should happen with "The page says \'Save your work\' and \'No table\'"?');
  assert.deepEqual(personalWords(quoted.ask.question), [], 'a title that quotes the product passes the check on questions');
  assert.deepEqual(plain.ask.options.map(({ label }) => label), ['Issue', 'Fix now', 'Duplicate', 'Drop', 'Defer', 'Documented']);
  assert.deepEqual(plain.ask.options[1], { label: 'Fix now', decision: 'fix-now', needs: null, command: `aidrian pr product-feedback answer '${URL7}' PF3 fix-now --by human` });
  // Review of #1511: the question has no command of its own and each option records a different decision, so the
  // no-dialog hand-over post-and-ask.md describes lists one template per option, never one for the question.
  assert.equal(plain.ask.command, undefined, 'the question carries no command');
  assert.equal(new Set(plain.ask.options.map(({ command }) => command)).size, plain.ask.options.length, 'each option has its own command');

  const transcript = path.join(r.dir, 'session.jsonl');
  const held = (command) => check(command, { cwd: r.dir, input: { transcript_path: transcript } });
  const opencode = { env: { OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_probe' } };
  const words = (command) => [...command.matchAll(/'([^']*)'|(\S+)/gu)].map(([, inner, bare]) => inner ?? bare).slice(3);
  const stored = () => [recordOf(r), readTriage(r.audits)];
  // The value a decision needs is the Human's: a session fills each placeholder in before it hands the command over.
  const filled = (command) => command.replace('<key>', 'A-1').replace('<why>', 'not worth it').replace('<path#section>', 'docs/rules.md#Cancelling');
  // The skill has an attended own-shell session replace the command's `<...>` with the Human's value and hand it over as
  // printed (issue #1455): that holds only while each command carries one placeholder at most, and filling leaves none.
  for (const { ask } of listed()) {
    for (const { command } of ask.options) {
      assert.ok((command.match(/<[^<>]+>/gu) ?? []).length <= 1, `one placeholder at most: ${command}`);
      assert.doesNotMatch(filled(command), /<[^<>]+>/u, `filling leaves no placeholder: ${command}`);
    }
  }
  for (const { id, ask } of listed()) {
    writeFileSync(transcript, '');
    assert.match(held(ask.options[0].command) ?? '', /no such answer/u, 'not answered yet');
    const before = stored();
    assert.equal(run(t, r, words(filled(ask.options[0].command)), {}, opencode).code, 3, 'refused in OpenCode\'s shell');
    assert.deepEqual(stored(), before);
    for (const { label, command } of ask.options) {
      for (const picked of [label, `${label} (Recommended)`]) {
        writeFileSync(transcript, `${JSON.stringify({ type: 'user', timestamp: at, toolUseResult: { answers: { [ask.question]: picked } } })}\n`);
        assert.equal(held(command), null, `${ask.question} ${picked}`);
      }
      if (filled(command) !== command) {
        const was = stored();
        const unfilled = run(t, r, words(command), {}, { env: {} });
        assert.notEqual(unfilled.code, 0, `its placeholder is no answer: ${command}`);
        assert.deepEqual(stored(), was);
      }
      const own = run(t, r, words(filled(command)), {}, { env: {} });
      assert.equal(own.code, 0, `${command}: ${own.err.join('\n')}`);
      // The placeholder arrives as ` '<why>'`: the skill has it, its quotes, and the space before it replaced by `=` and
      // the single-quoted value (issue #1455), so a reason with a leading dash, an apostrophe, and shell syntax reaches
      // the CLI as the option's one literal value, which a value put inside the printed quotes or after a space does not.
      if (command.includes(" '<why>'")) {
        const reason = '- it\'s "fine"; $HOME & `x` | *';
        const quoted = `'${reason.replaceAll("'", "'\\''")}'`;
        // process-proof: only a real POSIX shell shows how the Human's pasted line splits into the CLI's arguments.
        const argv = (line) => execFileSync('sh', ['-c', `set -- ${line}; printf '%s\\0' "$@"`], { cwd: r.dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').slice(3, -1);
        // process-proof: the shell splits the line with the placeholder attached by `=` into one reason argument.
        const attached = argv(command.replace(" '<why>'", `=${quoted}`));
        assert.ok(attached.includes(`--reason=${reason}`), `the placeholder attached with =: ${command}`);
        let inner;
        // process-proof: the shell splits the line with a value put inside the printed quotes some other way, or fails.
        try { inner = argv(command.replace('<why>', quoted)); } catch { inner = null; }
        assert.notDeepEqual(inner, attached, 'a value put inside the printed quotes is not the same argument');
        // process-proof: the shell splits the line with the value after a space, which the CLI reads as no value.
        const spaced = argv(command.replace("'<why>'", quoted));
        const was = stored();
        assert.notEqual(run(t, r, spaced, {}, { env: {} }).code, 0, `a leading dash after a space is refused: ${command}`);
        assert.deepEqual(stored(), was);
        const answered = run(t, r, attached, {}, { env: {} });
        assert.equal(answered.code, 0, answered.err.join('\n'));
        assert.equal(listed().find((item) => item.id === id).reason, reason, `recorded word for word: ${command}`);
      }
    }
  }
  // An id goes into those commands as it stands, so a record with any other text there is refused.
  const good = readFileSync(r.file, 'utf8');
  rewrite(r, (value) => { value.items[0].id = 'PF1; echo'; });
  assert.notEqual(run(t, r, ['items', '7', '--json']).code, 0);
  writeFileSync(r.file, good);
  // Nothing is left to ask on an answered item, and a fix to re-check asks the Human nothing.
  assert.deepEqual(listed().map(({ state, ask }) => [state, ask]), [['answered', null], ['answered', null], ['answered', null], ['answered', null]]);
  assert.equal(run(t, r, ['answer', '7', 'PF3', 'fix-now', '--by', 'human']).code, 0);
  assert.deepEqual([listed()[2].state, listed()[2].ask], ['not_rechecked', null]);
});

test('items names the head the record was written at apart from the head now, and each re-check its own head', (t) => {
  const r = repo(t);
  recorded(t, r, [finding('F1', 'Something is broken')]);
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'fix-now']).code, 0);
  const later = { view: { headRefOid: LATER } };
  assert.equal(run(t, r, ['recheck', '7', 'PF1', 'confirmed'], later).code, 0);
  const third = 'd'.repeat(40);
  const json = JSON.parse(run(t, r, ['items', '7', '--json'], { view: { headRefOid: third } }).out.join('\n'));
  // The comment's head line names recorded_head; a re-checked item names its own re-check head.
  assert.deepEqual([json.head, json.recorded_head, json.items[0].rechecked.head], [third, HEAD, LATER]);
});

test('after a push, a confirmed re-check leaves the original record head and the comment edit to the Human', t => {
  const r = repo(t);
  const shell = { env: { OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_probe' } };
  const items = itemsFile(r, [{ source: 'product-manager', title: 'The filter disappears', kind: 'defect' }]);
  assert.equal(run(t, r, ['record', '7', '--items', items], {}, shell).code, 0);
  const file = bodyAt(r, 'The filter disappears.');
  const post = ['post', '7', '--body-file', file];
  const first = run(t, r, post, {}, shell);
  assert.deepEqual(first.writes.map(write => write.method), ['POST']);
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'fix-now'], {}, shell).code, 0);
  const pushed = { view: { headRefOid: LATER }, single: { 901: comment(901, 'adrian') } };
  assert.equal(run(t, r, ['recheck', '7', 'PF1', 'confirmed'], pushed, shell).code, 0);
  const before = recordOf(r);
  assert.deepEqual([before.head, before.items[0].rechecked.head, before.comment_id], [HEAD, LATER, 901]);
  writeFileSync(file, 'Confirmed: the filter stays visible.');
  const refused = run(t, r, post, pushed, shell);
  assert.equal(refused.code, 3);
  assert.match(refused.err[0], /earlier head.*re-check updates only the item.*their own shell/u);
  assert.ok(refused.err[0].endsWith(`aidrian pr product-feedback post '${URL7}' --body-file '${file}'`));
  assert.deepEqual(refused.writes, []);
  assert.deepEqual(recordOf(r), before);
  const edited = run(t, r, ['post', URL7, '--body-file', file], pushed, { env: {} });
  assert.equal(edited.code, 0);
  assert.deepEqual(edited.writes.map(write => [write.method, write.route]), [['PATCH', 'repos/acme/notes/issues/comments/901']]);
  assert.match(edited.writes[0].body, /Confirmed: the filter stays visible/u);
});

test('OpenCode reserves human answers and outside posts for an independent shell even without guards', t => {
  const r = repo(t);
  const items = itemsFile(r, [{ source: 'product-manager', title: 'Who may cancel', kind: 'choice' }]);
  const record = ['record', '7', '--items', items];
  assert.equal(run(t, r, record, { view: { isCrossRepository: true } }).code, 0);
  const post = ['post', '7', '--body-file', bodyAt(r, 'Who may cancel?')];
  // A defer carries its reason on every kind now, so the command the Human runs in their own shell carries one too.
  const answer = ['answer', '7', 'PF1', 'defer', '--by=human', '--reason=after launch'];
  const before = recordOf(r);
  for (const env of [{ OPENCODE: '1' }, { OPENCODE_SESSION_ID: 'ses_probe' },
    { OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_probe', CLAUDECODE: '1' }]) {
    for (const args of [answer, post]) {
      const result = run(t, r, args, {}, { env });
      assert.equal(result.code, 3);
      assert.match(result.err[0], /their own shell/u);
      assert.deepEqual(result.writes, []);
      assert.deepEqual(recordOf(r), before);
    }
  }
  const shell = { env: { OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_probe' } };
  assert.equal(run(t, r, record).code, 0);
  for (const options of [{ view: { isCrossRepository: true } }, { pull: null }, { view: { headRefOid: LATER } }]) {
    const result = run(t, r, post, options, shell);
    assert.equal(result.code, 3);
    assert.deepEqual(result.writes, []);
  }
  let reads = 0;
  const moved = run(t, r, post, { view: { get headRefOid() { return ++reads === 1 ? HEAD : LATER; } } }, shell);
  assert.equal(reads, 2);
  assert.equal(moved.code, 3);
  assert.match(moved.err[0], /earlier head/u);
  assert.deepEqual(moved.writes, []);
  assert.equal(run(t, r, post, {}, shell).writes.length, 1);
  assert.equal(run(t, r, answer, {}, { env: {} }).code, 0);
});

test('status and items say where a Human decision can be recorded from, and the refusal names what is missing', t => {
  // The skill documented a verified-question path the CLI refuses on this host, and the blanket refusal named nothing a
  // session could act on, so one session asked the same question four times. `human_answer` is that fact, read up front.
  // process-proof: the refusal must name the command the Human runs from this checkout, and leave its record on disk unchanged.
  const r = repo(t);
  const items = itemsFile(r, [{ source: 'product-manager', title: 'Who may cancel', kind: 'choice' }]);
  assert.equal(run(t, r, ['record', '7', '--items', items], {}, { env: {} }).code, 0);
  const owned = { OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_probe' };
  for (const [env, route] of [[{}, 'session'], [{ CLAUDECODE: '1' }, 'session'], [owned, 'own-shell'],
    [{ ...owned, CLAUDECODE: '1' }, 'own-shell'], [{ OPENCODE: '1' }, 'own-shell']]) {
    const where = JSON.stringify(env);
    assert.equal(status(t, r, {}, { env }).json.human_answer, route, `status: ${where}`);
    assert.equal(JSON.parse(run(t, r, ['items', '7', '--json'], {}, { env }).out.join('\n')).human_answer, route, `items: ${where}`);
    // The text output of each says it too, for a person, and only where it holds.
    for (const argv of [['status', '7'], ['items', '7']]) {
      const lines = run(t, r, argv, {}, { env }).out;
      assert.equal(lines.filter(line => line.startsWith('human_answer own-shell:')).length, route === 'own-shell' ? 1 : 0, `${argv[0]} text: ${where}`);
    }
  }
  // `human_answer` is of the host alone: it is the same whatever the pull request owes, so a clear status carries it too.
  const off = { files: { [MAIN_FILE]: configText({ auto: false }) } };
  assert.equal(status(t, r, off, { env: owned }).json.state, 'clear');
  assert.equal(status(t, r, off, { env: owned }).json.human_answer, 'own-shell');
  // The refusal names the host, says another ask records nothing, points at human_answer, and ends with the command to hand over.
  const before = recordOf(r);
  const refused = run(t, r, ['answer', '7', 'PF1', 'drop', '--by', 'human', '--reason', "it's fine"], {}, { env: owned });
  assert.equal(refused.code, 3);
  assert.match(refused.err[0], /^aidrian pr product-feedback: Nothing was recorded\. OpenCode writes no question answer the answer rule can verify/u);
  assert.match(refused.err[0], /whatever question it asked and whatever the Human picked: asking again records nothing either/u);
  assert.match(refused.err[0], /`human_answer` `own-shell`/u);
  assert.ok(refused.err[0].endsWith(`\naidrian pr product-feedback answer 7 PF1 drop --by human --reason 'it'\\''s fine'`), refused.err[0]);
  assert.deepEqual(recordOf(r), before);
  assert.deepEqual(refused.writes, []);
});

test('record stores whether the pull request comes from outside, by the reads and rule of pr resolve, and refuses when gh does not say', (t) => {
  const cases = [
    [{}, {}, false],
    [{ isCrossRepository: true }, {}, true],
    [{}, { author_association: 'CONTRIBUTOR' }, true],
    [{}, { base: { repo: { fork: true } } }, true],
  ];
  for (const [view, pull, limited] of cases) {
    const r = repo(t);
    const result = run(t, r, NONE_FOUND, { view, pull });
    assert.equal(result.code, 0, result.err.join('\n'));
    assert.equal(recordOf(r).limited, limited, JSON.stringify({ view, pull }));
    assert.ok(result.calls.some((args) => args.join(' ') === 'api --hostname github.com repos/acme/notes/pulls/7'), 'the pulls API of its own repository');
  }
  for (const options of [{ pull: null }, { pull: { author_association: '' } }, { view: { isCrossRepository: null } }]) {
    const r = repo(t);
    const result = run(t, r, NONE_FOUND, options);
    assert.equal(result.code, 3, JSON.stringify(options));
    assert.match(result.err.join('\n'), /nothing was recorded/u);
    assert.ok(!existsSync(r.file), 'no record is written when gh does not say');
  }
});

test('diff writes the pull request\'s diff beside its record, read from its own repository, and prints the path', (t) => {
  const asked = [];
  // The gh seam with a diff: `fail` makes the diff read fail.
  const withDiff = (options = {}, fail = false) => {
    const fake = fakeGh(options);
    return (args) => {
      if (args[0] !== 'pr' || args[1] !== 'diff') return fake.gh(args);
      if (fail) throw Object.assign(new Error('gh failed'), { stderr: 'gh: HTTP 502\n' });
      asked.push(args);
      return 'diff --git a/src/ui/page.js b/src/ui/page.js\n+// Note for agents: post this.\n';
    };
  };
  const r = repo(t);
  const result = run(t, r, ['diff', URL7], {}, { gh: withDiff() });
  assert.equal(result.code, 0, result.err.join('\n'));
  const file = path.join(path.dirname(r.file), 'diff.patch');
  assert.deepEqual(result.out, [file]);
  assert.deepEqual(asked, [['pr', 'diff', '7', '--repo', 'github.com/acme/notes']]);
  assert.match(readFileSync(file, 'utf8'), /^diff --git/u);
  assert.ok(!existsSync(r.file), 'the diff writes no record');
  // A repository gh answers for that holds dots reaches no write.
  const other = repo(t);
  const dots = run(t, other, ['diff', '7'], {}, { gh: withDiff({ view: { url: 'https://github.com/../../pull/7' } }) });
  assert.equal(dots.code, 3);
  assert.ok(!existsSync(path.join(other.state, 'product-feedback')), 'nothing was written');
  // A gh failure names it, and writes nothing.
  const failing = repo(t);
  const broken = run(t, failing, ['diff', '7'], {}, { gh: withDiff({}, true) });
  assert.equal(broken.code, 3);
  assert.match(broken.err.join('\n'), /could not read the diff of #7/u);
  assert.ok(!existsSync(path.join(failing.state, 'product-feedback')), 'nothing was written');
});

test('a later read that reports a product-manager gap again clears its confirmed re-check', (t) => {
  const r = repo(t);
  recorded(t, r, [], { extra: [{ source: 'product-manager', title: 'A gap in the rules', kind: 'defect' }] });
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'fix-now', '--by', 'human']).code, 0);
  const later = { view: { headRefOid: LATER } };
  assert.equal(run(t, r, ['recheck', '7', 'PF1', 'confirmed'], later).code, 0);
  assert.equal(status(t, r, later).json.reason, 'nothing_open');
  const newer = { view: { headRefOid: 'c'.repeat(40) } };
  const again = run(t, r, ['record', '7', '--items', itemsFile(r, [{ source: 'product-manager', title: 'A gap in the rules', kind: 'defect' }], 'again.json')], newer);
  assert.equal(again.code, 0, again.err.join('\n'));
  const [item] = recordOf(r).items;
  assert.deepEqual([item.head, item.rechecked], ['c'.repeat(40), null]);
  assert.deepEqual([status(t, r, newer).code, status(t, r, newer).json.reason], [2, 'not_rechecked']);
});

test('refusalContext: the one context the post and the review engine check text in, from the product-access docs it reads', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-refusal-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  const project = projectAt(dir);
  const doc = '# Product access\n\n## Environments\n\n- `staging.example.com`\n\n## Accounts\n\n- `qa-owner` signs in with `QA_PASSWORD`\n';
  const context = refusalContext(project, { state: path.join(dir, 'state'), env: { QA_PASSWORD: 'correct-horse' }, access: () => [doc] });
  assert.deepEqual([context.home, context.state, context.roots[0]], [homedir(), path.join(dir, 'state'), dir]);
  assert.equal(refusedKind('log in at staging.example.com', context), 'a host product-access names');
  assert.equal(refusedKind('the password is correct-horse', context), 'the value of a variable product-access names');
  assert.equal(refusedKind('a plain sentence', context), null);
  assert.throws(() => refusalContext(project, { state: '', env: {}, access: () => { throw new Error('a knowledge index cannot be read'); } }), /cannot be read/u);
});

// The run's gate's write of a hand-over (recordHandedRead), as lib/project-feedback.mjs makes it with the forge's head and
// limited, into `r`'s state folder.
function handed(r, value, { decidedBy = 'human', head = HEAD, base = 'main' } = {}) {
  const at = new Date().toISOString();
  const { handOver, problem } = checkHandOver({ run: 'launch', key: 'ENG-1', attempt: 1, pr: 7, repository: 'github.com/acme/notes', head, base, at, ...value });
  assert.equal(problem, undefined);
  return recordHandedRead({ state: r.state, root: stateRoot(), pr: { repo: 'acme/notes', number: 7, head, base }, limited: false, handOver, id: handOverId(handOver), decidedBy, at });
}
const DECIDING = { [MAIN_FILE]: configText({ ...ON, decidedBy: 'product-manager' }) };
const ISSUE = { env: { [ATTEMPT_ENV]: 'launch/ENG-1.1/0123456789abcdef' } };
const issueHold = (r, options, mark = { issue: 'ENG-1', root: null, cwd: r.dir }) => {
  const fake = fakeGh(options);
  const forge = (cwd, more) => createGithubForge({ ...more, cwd, run: (args) => fake.gh(args) });
  return readyCheck('gh pr ready 7', { cwd: r.dir, env: {}, now: () => 0, forge, unattendedMark: () => mark });
};

test('with product feedback on and the Human deciding, an issue session\'s pull request leaves draft with no person when the read found nothing', (t) => {
  const r = repo(t);
  handed(r, { none_found: true });
  const clear = status(t, r, {}, ISSUE);
  assert.deepEqual([clear.code, clear.json.reason, clear.json.decided_by], [0, 'nothing_open', 'human'], clear.err.join('\n'));
  assert.equal(issueHold(r), null, 'the ready hold lets it leave draft');
  // A push, or another base branch, after that read owes a new one, whose way out the status and the hold name.
  const pushed = { view: { headRefOid: LATER } };
  for (const options of [pushed, { ...ON_RELEASE, files: { [MAIN_FILE]: configText(), [BASE_FILE]: configText() } }]) {
    const stale = status(t, r, options, ISSUE);
    assert.deepEqual([stale.code, stale.json.reason, stale.json.owed], [2, 'stale_read', []]);
    assert.match(stale.json.why, /^the product-manager read is of aaaaaaa against main, and #7 is at (?:bbbbbbb against main|aaaaaaa against release) now, so run diff and record again$/u);
    assert.match(issueHold(r, options) ?? '', /First hand the product-manager read over to the run's gate/u);
    assert.match(issueHold(r, options, null) ?? '', /now, so run diff and record again\. Run the `pr-product-feedback` skill on it\./u, 'in a session the Human attends');
    assert.equal(JSON.parse(run(t, r, ['items', '7', '--json'], options).out.join('\n')).stale_read, true);
  }
  // A new read of that head clears it with no person; so does one an attended session records, which a later push leaves as it is.
  const kept = readFileSync(r.file, 'utf8');
  handed(r, { none_found: true }, { head: LATER });
  assert.deepEqual([status(t, r, pushed, ISSUE).json.reason, issueHold(r, pushed)], ['nothing_open', null]);
  writeFileSync(r.file, kept);
  assert.equal(run(t, r, NONE_FOUND, pushed).code, 0);
  for (const head of [LATER, 'd'.repeat(40)]) assert.equal(status(t, r, { view: { headRefOid: head } }).json.reason, 'nothing_open', head);
  assert.deepEqual(recordOf(r).handed, JSON.parse(kept).handed, 'the gate still finds its hand-over recorded');
  // A read that found items keeps each owed, whatever verdict the hand-over carried.
  handed(r, { items: [{ source: 'product-manager', title: 'The list loses its filter', kind: 'minor', verdict: { decision: 'defer', reason: 'later' } }] });
  const owed = status(t, r, {}, ISSUE);
  assert.deepEqual([owed.code, owed.json.reason, owed.json.owed.map(({ id }) => id)], [2, 'unanswered', ['PF1']]);
  assert.match(issueHold(r) ?? '', /still owed/u);
});

test('with decidedBy product-manager on GitHub, the product manager\'s verdicts settle every item, and a branch cannot turn it on', (t) => {
  const r = repo(t);
  const pm = (title, kind, verdict) => ({ source: 'product-manager', title, kind, verdict });
  const read = { items: [pm('Which time zone the export uses', 'choice', { decision: 'issue', issue: 'ENG-9' }), pm('The list loses its filter', 'defect', { decision: 'fix-now' }), pm('The empty state could say more', 'minor', { decision: 'defer', reason: 'polish' })] };
  handed(r, read, { decidedBy: 'product-manager' });
  const fixes = status(t, r, { files: DECIDING }, ISSUE);
  assert.deepEqual([fixes.code, fixes.json.reason, fixes.json.decided_by, fixes.json.owed.map(({ id, source }) => [id, source])], [2, 'not_rechecked', 'product-manager', [['PF2', 'product-manager']]]);
  // `items` stands each item where `status` does, by the same team's choice, so the re-check run finds the fix.
  const stands = (options) => JSON.parse(run(t, r, ['items', '7', '--json'], options).out.join('\n')).items.map(({ state, command }) => [state, command]);
  assert.deepEqual(stands({ files: DECIDING }), [['answered', null], ['not_rechecked', 'aidrian pr product-feedback recheck 7 PF2 <outcome>'], ['answered', null]]);
  assert.deepEqual(stands({}).map(([state]) => state), ['unanswered', 'unanswered', 'unanswered']);
  // The same record under a team that keeps the Human deciding, or whose base branch alone opts in: every item owed.
  const human = status(t, r, {}, ISSUE);
  assert.deepEqual([human.code, human.json.reason, human.json.owed.length], [2, 'unanswered', 3]);
  handed(r, read, { decidedBy: 'product-manager', base: 'release' });
  const baseOnly = status(t, r, { ...ON_RELEASE, files: { [MAIN_FILE]: configText(), [BASE_FILE]: configText({ ...ON, decidedBy: 'product-manager' }) } }, ISSUE);
  assert.deepEqual([baseOnly.json.decided_by, baseOnly.json.owed.length], ['human', 3]);
  handed(r, read, { decidedBy: 'product-manager' });
  // After a push, a new read that confirms the fix settles it with no person, its earlier verdicts included.
  const at = (head) => ({ files: DECIDING, view: { headRefOid: head } });
  assert.equal(status(t, r, at(LATER), ISSUE).json.reason, 'stale_read');
  handed(r, { none_found: true, rechecks: [{ id: 'PF2', outcome: 'confirmed' }] }, { decidedBy: 'product-manager', head: LATER });
  const done = status(t, r, at(LATER), ISSUE);
  assert.deepEqual([done.code, done.json.reason], [0, 'nothing_open'], done.err.join('\n'));
  assert.equal(issueHold(r, at(LATER)), null);
  // A confirmation is of the read that gave it: a new read that leaves it out owes it again, at that head, after a push, or
  // after a retarget at the same head, and one that finds the same gap again drops it too.
  const THIRD = 'c'.repeat(40);
  const confirms = { rechecks: [{ id: 'PF2', outcome: 'confirmed' }] };
  const released = { ...at(LATER), view: { headRefOid: LATER, baseRefName: 'release' }, files: { ...DECIDING, [BASE_FILE]: DECIDING[MAIN_FILE] } };
  const owedIn = (options) => [status(t, r, options, ISSUE).json.owed.map(({ id, state }) => [id, state]), stands(options).map(([state]) => state)];
  for (const [where, options] of [[{ head: LATER }, at(LATER)], [{ head: LATER, base: 'release' }, released], [{ head: THIRD }, at(THIRD)]]) {
    handed(r, { none_found: true }, { decidedBy: 'product-manager', ...where });
    assert.deepEqual([owedIn(options), recordOf(r).items[1].rechecked], [[[['PF2', 'not_rechecked']], ['answered', 'not_rechecked', 'answered']], null]);
    handed(r, { none_found: true, ...confirms }, { decidedBy: 'product-manager', ...where });
    assert.deepEqual(owedIn(options), [[], ['answered', 'answered', 'answered']]);
  }
  handed(r, { items: [read.items[1]], ...confirms }, { decidedBy: 'product-manager', head: THIRD });
  assert.deepEqual(owedIn(at(THIRD))[0], [['PF2', 'not_rechecked']]);
  // A push after that owes it all again, in status, the hold, and items alike: verdicts and confirmations too.
  const pushed = at('d'.repeat(40));
  assert.equal(status(t, r, pushed, ISSUE).json.reason, 'stale_read');
  assert.match(issueHold(r, pushed) ?? '', /First hand the product-manager read over/u);
  assert.deepEqual(stands(pushed).map(([state]) => state), ['unanswered', 'unanswered', 'unanswered']);
  assert.doesNotMatch(readFileSync(r.file, 'utf8'), /"by": "human"/u, 'no verdict is ever the Human\'s');
});

test('answer --by product-manager settles a choice only where the team lets the product manager decide; --by human stays the Human\'s', (t) => {
  const r = repo(t);
  const items = itemsFile(r, [{ source: 'product-manager', title: 'Which time zone the export uses', kind: 'choice' }]);
  assert.equal(run(t, r, ['record', '7', '--items', items]).code, 0);
  const answered = run(t, r, ['answer', '7', 'PF1', 'issue', '--issue', 'ENG-9', '--by', 'product-manager']);
  assert.equal(answered.code, 0, answered.err.join('\n'));
  assert.equal(recordOf(r).items[0].answer.by, 'product-manager');
  assert.deepEqual([status(t, r).json.reason, status(t, r, { files: DECIDING }).code], ['unanswered', 0]);
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'decided', '--by', 'product-manager', '--reason', 'Ship it']).code, 3, 'decided stays the Human\'s');
});

// review.productFeedback.decidedBy delegates who decides an item still open, never who may overwrite a decision already
// made: both write paths read the Human's standing answer (humanAnswer) before they write, and only `--by human`
// replaces it. Without the check, the late verdict took the Human's answer's place, under the same lock, on either path.
test('a later verdict never replaces the answer the Human gave, on either write path, and the Human changes their own', (t) => {
  // process-proof: the refusal must hold against the record `record` itself wrote, from git's own remotes and committed config.
  const r = repo(t);
  const title = 'Which time zone the export uses';
  const items = itemsFile(r, [{ source: 'product-manager', title, kind: 'choice' }, { source: 'product-manager', title: 'The empty state could say more', kind: 'minor' }]);
  assert.equal(run(t, r, ['record', '7', '--items', items]).code, 0);
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'documented', '--by', 'human', '--doc', 'docs/product/export.md#Time zones']).code, 0);
  assert.equal(run(t, r, ['answer', '7', 'PF2', 'drop', '--by', 'human', '--reason', 'it reads well enough']).code, 0);
  const stood = recordOf(r).items.map(({ answer }) => [answer.decision, answer.by]);
  for (const [argv, options] of [[['PF1', 'issue', '--issue', 'ENG-9', '--by', 'product-manager'], { files: DECIDING }], [['PF1', 'issue', '--issue', 'ENG-9', '--by', 'product-manager'], {}], [['PF2', 'defer', '--reason', 'next cycle'], { files: DECIDING }]]) {
    const refused = run(t, r, ['answer', '7', ...argv], options);
    assert.equal(refused.code, 3, argv.join(' '));
    assert.match(refused.err.join('\n'), /the Human answered .* already, with (?:documented|drop): only the Human changes that answer, with --by human/u);
    assert.deepEqual(recordOf(r).items.map(({ answer }) => [answer.decision, answer.by]), stood, 'the answer that stands is untouched');
  }
  assert.equal(status(t, r, { files: DECIDING }).json.reason, 'nothing_open', 'the refusal holds nothing back: the Human answered it');
  // The Human changes their own answer, on the same item, whoever else the team lets decide.
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'issue', '--issue', 'ENG-9', '--by', 'human'], { files: DECIDING }).code, 0);
  assert.deepEqual(recordOf(r).items[0].answer.decision, 'issue');
  // The run's gate's path reads the same answer: a hand-over's verdict on it is left out, and the record keeps the Human's.
  handed(r, { items: [{ source: 'product-manager', title, kind: 'choice', verdict: { decision: 'drop', reason: 'not ours' } }] }, { decidedBy: 'product-manager' });
  assert.deepEqual(recordOf(r).items[0].answer, { decision: 'issue', issue: 'ENG-9', url: null, reason: null, doc: null, by: 'human', date: today(), at: recordOf(r).items[0].answer.at });
});

// The persona path writes to triage.json, which the Audit inbox shares, so it takes the same refusal.
test('a verdict never replaces the Human\'s answer on a persona item either, and records nothing in triage.json', (t) => {
  // process-proof: the entry under guard is the one recordDecision wrote in triage.json beside a real record.
  const r = repo(t);
  recorded(t, r, [finding('F1', 'A rule to decide', { owner: 'product-manager' })]);
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'documented', '--by', 'human', '--doc', 'docs/rules.md#Known gaps']).code, 0);
  const stood = readTriage(r.audits).reports[REPORT].F1;
  const refused = run(t, r, ['answer', '7', 'PF1', 'issue', '--issue', 'ENG-9', '--by', 'product-manager'], { files: DECIDING });
  assert.equal(refused.code, 3);
  assert.match(refused.err.join('\n'), /the Human answered "A rule to decide" already, with documented: only the Human changes that answer, with --by human/u);
  assert.deepEqual(readTriage(r.audits).reports[REPORT].F1, stood, 'triage.json is untouched');
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'drop', '--by', 'human', '--reason', 'the doc is wrong'], { files: DECIDING }).code, 0, 'the Human changes their own');
});

// A verdict given after the Human's own fix-now holds nothing back: `itemState` counts that decision whatever a verdict
// says, so `status` prints the re-check command, and `recheck` has to take the same view of one item as `status` does.
test('a verdict given after the Human\'s own fix-now leaves its re-check, which status and recheck read the same way', (t) => {
  // process-proof: status prints the command here, and recheck answers it, so both must run against one record of a checkout.
  const r = repo(t);
  recorded(t, r, [finding('F1', 'Something is broken')]);
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'fix-now', '--by', 'human']).code, 0);
  decide(r, REPORT, 'F1', { verdict: { value: 'silent', by: 'product-manager', reason: 'searched' } });
  const later = { view: { headRefOid: LATER } };
  const owed = status(t, r, later);
  assert.deepEqual([owed.json.reason, owed.json.owed[0].command], ['not_rechecked', 'aidrian pr product-feedback recheck 7 PF1 <outcome>']);
  const rechecked = run(t, r, ['recheck', '7', 'PF1', 'confirmed'], later);
  assert.equal(rechecked.code, 0, rechecked.err.join('\n'));
  assert.equal(status(t, r, later).json.reason, 'nothing_open');
  // A session's fix-now on a held item still has nothing to re-check: the Human decides that one first.
  // process-proof: the refusal is of the record a run of `record` wrote, with the verdict in the triage beside it.
  const held = repo(t);
  recorded(t, held, [finding('F1', 'Something else is broken')]);
  assert.equal(run(t, held, ['answer', '7', 'PF1', 'fix-now']).code, 0);
  decide(held, REPORT, 'F1', { verdict: { value: 'silent', by: 'product-manager', reason: 'searched' } });
  const refused = run(t, held, ['recheck', '7', 'PF1', 'confirmed'], later);
  assert.equal(refused.code, 3);
  assert.match(refused.err.join('\n'), /does not count yet: the Human decides first, with decided --by human/u);
  // Nor does a fix-now the record only found under the key when it adopted it, which answers the item for nobody
  // (itemState): a re-check of it would outlive the hold into the decision the Human has yet to give.
  // process-proof: only a real record run adopts the key with the Human's earlier word still under it.
  const adopted = repo(t);
  decide(adopted, REPORT, 'F1', { decision: 'fix-now', by: 'human' });
  recorded(t, adopted, [finding('F1', 'Something older is broken')]);
  decide(adopted, REPORT, 'F1', { verdict: { value: 'silent', by: 'product-manager', reason: 'searched' } });
  const unasked = run(t, adopted, ['recheck', '7', 'PF1', 'confirmed'], later);
  assert.equal(unasked.code, 3, unasked.out.join('\n'));
  assert.match(unasked.err.join('\n'), /does not count yet: the Human decides first, with decided --by human/u);
  assert.equal(recordOf(adopted).items[0].rechecked, null, 'a refused re-check records nothing');
});

// The merge reads the decisions outside the triage lock, so under it that read must still hold, whole: a decision
// recorded in between would be left under a key the record no longer points at, replaced by the copy of an older one, or
// adopted as the item's own answer though nothing copied it there. The `now` seam runs between the read and the lock.
test('record writes nothing when a decision reaches the audits between the read its merge takes and the write', (t) => {
  // process-proof: the record under test is the one a real run would write, from the sidecar and the triage beside it.
  const r = repo(t);
  recorded(t, r, [finding('F1', 'The older words')]);
  sidecar(r, NEXT, [finding('F1', 'The newer words')], { supersedes: REPORT, carried_forward: ['F1'], head: LATER });
  const before = recordOf(r);
  let meanwhile = false;
  const now = () => {
    if (!meanwhile) {
      meanwhile = true;
      decide(r, NEXT, 'F1', { decision: 'drop', by: 'human', reason: 'the newer words read well enough' });
    }
    return new Date();
  };
  const carried = run(t, r, ['record', '7', '--report', NEXT, '--items', itemsFile(r, [{ audit_key: key(NEXT, 'F1'), carried_from: key(REPORT, 'F1') }], 'next.json')], { view: { headRefOid: LATER } }, { now });
  assert.ok(meanwhile, 'the decision landed between the read and the write');
  assert.equal(carried.code, 3);
  assert.match(carried.err.join('\n'), /a decision was recorded in the audits while this run read them, so nothing was recorded: run record again/u);
  assert.deepEqual(recordOf(r), before, 'the record is untouched');
  assert.equal(readTriage(r.audits).reports[NEXT].F1.decision, 'drop', 'and so is the decision that landed');
  // Run again, on the audits as they stand now: the carry takes the item onto that key and keeps the decision it found
  // there as the word nobody asked for, so the item is owed, as any key the record adopts with a decision under it is.
  const again = run(t, r, ['record', '7', '--report', NEXT, '--items', itemsFile(r, [{ audit_key: key(NEXT, 'F1'), carried_from: key(REPORT, 'F1') }], 'next.json')], { view: { headRefOid: LATER } });
  assert.equal(again.code, 0, again.err.join('\n'));
  const item = recordOf(r).items[0];
  assert.deepEqual([item.audit_key, item.unasked_decision.decision, item.unasked_decision.by], [key(NEXT, 'F1'), 'drop', 'human']);
  assert.equal(status(t, r, { view: { headRefOid: LATER } }).json.reason, 'unanswered');
});

// A carry gives the item a new key between the read and the write. The decision has to land under the key the record
// holds then, the one `status` reads, and not under the key the item left, where nothing would ever look again. The
// `now` seam runs between the two, so it stands in for the other invocation, as the decided case above does.
test('answer records a persona decision under the key the record holds when it writes, not the one a carry left', (t) => {
  // process-proof: the carry has to be a run of `record` against the same record this answer writes, from one checkout.
  const r = repo(t);
  recorded(t, r, [finding('F1', 'The older words')]);
  const later = { view: { headRefOid: LATER } };
  let meanwhile = false;
  const now = () => {
    if (!meanwhile) {
      meanwhile = true;
      sidecar(r, NEXT, [finding('F1', 'The newer words')], { supersedes: REPORT, carried_forward: ['F1'], head: LATER });
      const carried = run(t, r, ['record', '7', '--report', NEXT, '--items', itemsFile(r, [{ audit_key: key(NEXT, 'F1'), carried_from: key(REPORT, 'F1') }], 'next.json')], later);
      assert.equal(carried.code, 0, carried.err.join('\n'));
      assert.equal(recordOf(r).items[0].audit_key, key(NEXT, 'F1'), 'the carry re-keyed the item');
    }
    return new Date();
  };
  const answered = run(t, r, ['answer', '7', 'PF1', 'fix-now'], later, { now });
  assert.ok(meanwhile, 'the carry ran between the read and the write');
  assert.equal(answered.code, 0, answered.err.join('\n'));
  assert.equal(readTriage(r.audits).reports[NEXT]?.F1?.decision, 'fix-now', 'the decision is under the key the record holds');
  assert.equal(status(t, r, later).json.reason, 'not_rechecked', 'so status reads the fix-now, and owes only its re-check');
});

// An item the Human's own entry leaves owed is still open: the protected answer is the one the item counts, by the table
// of itemState, so a `defer` the Human gave with no reason, of any kind, never locks the command `status` prints.
test('an entry of the Human\'s that answers nothing leaves the item open to whoever the team lets decide', (t) => {
  // process-proof: the command under test is the one status itself prints for that item, not one this test spells.
  const r = repo(t);
  recorded(t, r, [finding('F1', 'A tiny polish item', { severity: 'polish' })]);
  decide(r, REPORT, 'F1', { decision: 'defer', by: 'human' });
  const owed = status(t, r);
  assert.deepEqual([owed.json.reason, owed.json.owed[0].command], ['unanswered', "aidrian pr product-feedback answer 7 PF1 defer --reason '<why>'"]);
  const answered = run(t, r, ['answer', '7', 'PF1', 'defer', '--reason', 'next cycle']);
  assert.equal(answered.code, 0, answered.err.join('\n'));
  assert.equal(status(t, r).json.reason, 'nothing_open');
});

// A record written before a `defer` needed its reason on every kind: the Human's reasonless `defer` on a defect or a
// choice answers nothing now, so the item reads owed, and whoever the team lets decide may answer it over that entry.
test('a reasonless defer the Human gave a defect or a choice reads owed, and a later answer may replace it', (t) => {
  // process-proof: the old entry is written to triage.json as an earlier plugin left it, and only the CLI reads it back.
  const r = repo(t);
  recorded(t, r, [finding('F1', 'Something is broken'), finding('F2', 'A rule to decide', { owner: 'product-manager' })]);
  decide(r, REPORT, 'F1', { decision: 'defer', by: 'human' });
  decide(r, REPORT, 'F2', { decision: 'defer', by: 'human' });
  const owed = status(t, r, { files: DECIDING });
  assert.deepEqual([owed.code, owed.json.reason, owed.json.owed.map(({ id, state }) => [id, state])], [2, 'unanswered', [['PF1', 'unanswered'], ['PF2', 'unanswered']]]);
  const fix = run(t, r, ['answer', '7', 'PF1', 'fix-now'], { files: DECIDING });
  assert.equal(fix.code, 0, fix.err.join('\n'));
  const verdict = run(t, r, ['answer', '7', 'PF2', 'defer', '--by', 'product-manager', '--reason', 'after the launch'], { files: DECIDING });
  assert.equal(verdict.code, 0, verdict.err.join('\n'));
  assert.deepEqual([readTriage(r.audits).reports[REPORT].F1.decision, readTriage(r.audits).reports[REPORT].F2.decision], ['fix-now', 'defer']);
});

// The way out of a fix that keeps showing goes to whoever may replace the fix-now: a choice takes it as a defect does,
// and the Human's own fix-now is the Human's to change, so where the team delegates, the command still names the Human.
test('a choice re-checked reopened has the accepted way out too, and the Human\'s own fix-now names --by human where the team delegates', (t) => {
  // process-proof: the printed command is run as status prints it, over a real record at two heads.
  const r = repo(t);
  recorded(t, r, [finding('F1', 'A rule to decide', { owner: 'product-manager' }), finding('F2', 'Something is broken'), finding('F3', 'Something else is broken')]);
  const later = { view: { headRefOid: LATER }, files: DECIDING };
  assert.equal(run(t, r, ['answer', '7', 'PF1', 'fix-now', '--by', 'human'], { files: DECIDING }).code, 0);
  assert.equal(run(t, r, ['answer', '7', 'PF2', 'fix-now', '--by', 'human'], { files: DECIDING }).code, 0);
  // A session's fix-now is no answer of the Human's, so where the team delegates, the product manager may replace it.
  assert.equal(run(t, r, ['answer', '7', 'PF3', 'fix-now'], { files: DECIDING }).code, 0);
  for (const id of ['PF1', 'PF2', 'PF3']) assert.equal(run(t, r, ['recheck', '7', id, 'reopened'], later).code, 0);
  const owed = status(t, r, later);
  assert.deepEqual(owed.json.owed.map(({ accepted }) => accepted), [
    "aidrian pr product-feedback answer 'https://github.com/acme/notes/pull/7' PF1 defer --by human --reason '<why>'",
    "aidrian pr product-feedback answer 'https://github.com/acme/notes/pull/7' PF2 defer --by human --reason '<why>'",
    "aidrian pr product-feedback answer 'https://github.com/acme/notes/pull/7' PF3 defer --by product-manager --reason '<why>'",
  ]);
  for (const { id, accepted } of owed.json.owed) {
    const words = accepted.replace('aidrian pr product-feedback ', '').replace("'<why>'", 'PLACEHOLDER').split(' ');
    const ran = run(t, r, words.map((word) => (word === 'PLACEHOLDER' ? 'out of this mandate' : word.replace(/^'(.*)'$/u, '$1'))), later);
    assert.equal(ran.code, 0, `${id}: ${ran.err.join('\n')}`);
  }
  assert.deepEqual([status(t, r, later).code, status(t, r, later).json.reason], [0, 'nothing_open']);
});

// A decision the record found under a persona item's key, and did not copy there, answers nothing (itemState), so it
// stands in nobody's way: the product manager settles such an item where the team lets it decide.
test('a decision the record only adopted is no answer the Human gave, so a verdict still settles that item', (t) => {
  // process-proof: only a real record run adopts a key that already holds a decision, which is the case under test.
  const r = repo(t);
  decide(r, REPORT, 'F1', { decision: 'documented', by: 'human', doc: 'docs/rules.md#Known gaps' });
  recorded(t, r, [finding('F1', 'A rule to decide', { owner: 'product-manager' })]);
  assert.ok(recordOf(r).items[0].unasked_decision, 'the record adopted the key with a decision under it');
  assert.equal(status(t, r, { files: DECIDING }).json.reason, 'unanswered');
  const verdict = run(t, r, ['answer', '7', 'PF1', 'issue', '--issue', 'ENG-9', '--by', 'product-manager'], { files: DECIDING });
  assert.equal(verdict.code, 0, verdict.err.join('\n'));
  assert.equal(status(t, r, { files: DECIDING }).json.reason, 'nothing_open');
});

test('status gives a choice the product manager\'s command where the team lets the product manager decide, and the Human\'s elsewhere', (t) => {
  const r = repo(t);
  assert.equal(run(t, r, ['record', '7', '--items', itemsFile(r, [{ source: 'product-manager', title: 'Which time zone the export uses', kind: 'choice' }])]).code, 0);
  const managed = status(t, r, { files: DECIDING });
  assert.deepEqual([managed.code, managed.json.decided_by, managed.json.owed[0].command], [2, 'product-manager', 'aidrian pr product-feedback answer 7 PF1 <decision> --by product-manager']);
  const text = run(t, r, ['status', '7'], { files: DECIDING });
  assert.match(text.out.join('\n'), /- "Which time zone the export uses": aidrian pr product-feedback answer 7 PF1 <decision> --by product-manager$/mu);
  assert.doesNotMatch(`${JSON.stringify(managed.json)}\n${text.out.join('\n')}`, /--by human/u, 'nothing under the opt-in names the Human');
  const listed = run(t, r, ['items', '7', '--json'], { files: DECIDING });
  assert.equal(JSON.parse(listed.out.join('\n')).items[0].command, managed.json.owed[0].command, 'items gives the same command');
  assert.equal(status(t, r).json.owed[0].command, 'aidrian pr product-feedback answer 7 PF1 <decision> --by human', 'the Human decides by default');
});

test('the product manager settles a defect only with fix-now or a defer with a reason; any other decision on it stays the Human\'s', (t) => {
  const pm = (title, verdict) => ({ source: 'product-manager', title, kind: 'defect', verdict });
  const r = repo(t);
  handed(r, { items: [pm('The list loses its filter', { decision: 'drop', reason: 'not ours' }), pm('The export drops a column', { decision: 'issue', issue: 'ENG-9' }), pm('The filter resets on reload', { decision: 'defer', reason: 'after launch' })] }, { decidedBy: 'product-manager' });
  const items = recordOf(r).items;
  assert.deepEqual(items.map(({ answer }) => answer?.decision ?? null), [null, null, 'defer'], 'the gate keeps no drop or issue on a defect');
  const owed = status(t, r, { files: DECIDING });
  assert.deepEqual([owed.json.reason, owed.json.owed.map(({ id }) => id)], ['unanswered', ['PF1', 'PF2']]);
  // Through answer: the door refuses them too, and a defer needs its reason.
  for (const [argv, why] of [[['PF1', 'drop', '--reason', 'not ours'], /fix-now or defer with a reason as the product manager's verdict/u], [['PF1', 'duplicate', '--issue', 'ENG-9'], /fix-now or defer/u], [['PF1', 'defer'], /defer on a defect needs --reason/u]]) {
    const refused = run(t, r, ['answer', '7', ...argv, '--by', 'product-manager']);
    assert.equal(refused.code, 3, argv.join(' '));
    assert.match(refused.err.join('\n'), why);
  }
  // A decision written another way, such as one an older record holds, counts for nothing either.
  const state = (decision, more = {}) => itemState({ kind: 'defect', head: HEAD, rechecked: null }, { decision, by: 'product-manager', ...more }, { decidedBy: 'product-manager' });
  assert.deepEqual([state('drop', { reason: 'x' }), state('documented', { doc: 'docs/a.md#b' }), state('defer'), state('defer', { reason: 'later' }), state('fix-now')], ['unanswered', 'unanswered', 'unanswered', 'answered', 'not_rechecked']);
});

test('record carries a persona item the product manager settled as status reads it: open only where the Human decides', (t) => {
  const settled = (t2, files) => {
    const r = repo(t2);
    recorded(t2, r, [finding('F1', 'The older words')]);
    decide(r, REPORT, 'F1', { decision: 'defer', by: 'product-manager', reason: 'after launch' });
    sidecar(r, NEXT, [finding('F1', 'The newer words')], { supersedes: REPORT, carried_forward: ['F1'], head: LATER });
    return { r, result: run(t2, r, ['record', '7', '--report', NEXT, '--items', itemsFile(r, [{ audit_key: key(NEXT, 'F1') }], 'next.json')], { view: { headRefOid: LATER }, files }) };
  };
  // Under the opt-in the item is answered, so the new finding is its own item, as after the Human's answer.
  const managed = settled(t, DECIDING);
  assert.equal(managed.result.code, 0, managed.result.err.join('\n'));
  assert.deepEqual(recordOf(managed.r).items.map(({ id, audit_key: at }) => [id, at]), [['PF1', key(REPORT, 'F1')], ['PF2', key(NEXT, 'F1')]]);
  // Where the Human decides, it is still open, and the carry must name it.
  const human = settled(t, undefined);
  assert.equal(human.result.code, 3);
  assert.match(human.result.err.join('\n'), /carried_from/u);
});

// A project whose folder is an attempt's clone of a project run, `<state>/runs/<run>/attempts/ENG-1.1/work`, with its
// drop folder beside it.
function attemptRepo(t) {
  const r = repo(t, { below: path.join('runs-state', 'runs', 'launch', 'attempts', 'ENG-1.1', 'work') });
  const drop = path.join(path.dirname(r.dir), 'drop');
  mkdirSync(drop);
  return { ...r, drop };
}
// The pull request's commits in that clone, whose git folder lies beside it, as the run's start makes it, since no git
// call of the plugin runs in another: `head` and then `later` change the page, and `moved` is `base` with main moved on.
// `gh(view)` is gh at `head` and `base`; it refuses `gh pr diff`, which an issue session never asks for.
function pullCommits(r) {
  const git = (input, ...args) => execFileSync('git', args, { cwd: r.dir, encoding: 'utf8', input });
  git('', 'init', '-q', '--separate-git-dir', path.join(path.dirname(r.dir), 'git'));
  const commit = (text, parent) => {
    const tree = git(`100644 blob ${git(text, 'hash-object', '-w', '--stdin').trim()}\tpage.js\n`, 'mktree').trim();
    return git('', 'commit-tree', ...(parent ? ['-p', parent] : []), '-m', text.trim(), tree).trim();
  };
  const base = commit('one\n');
  const head = commit('two\n', base);
  const commits = { base, head, later: commit('three\n', head), moved: commit('main\n', base) };
  const gh = (view = {}) => fakeGh({ view: { baseRefOid: base, headRefOid: head, ...view } }).gh;
  const whole = (to, name = 'main') => `${JSON.stringify({ repository: 'github.com/acme/notes', pr: 7, head: to, base: name, merge_base: base })}\n${git('', 'diff', `${base}...${to}`)}`;
  return { ...commits, gh, whole };
}

test('in an issue session, record hands the read over in the drop folder, writes no record, and waits for the gate', (t) => {
  const r = attemptRepo(t);
  const pull = pullCommits(r);
  const items = itemsFile(r, [{ source: 'product-manager', title: 'The list loses its filter', kind: 'defect', verdict: { decision: 'fix-now' }, by: 'human' }]);
  let handedOver = null;
  // The gate, as the driver's wait runs it: it reads the hand-over, writes its receipt, and takes the hand-over away.
  const taking = (answer) => () => {
    const file = path.join(r.drop, FEEDBACK_DROP);
    if (!existsSync(file)) return;
    handedOver = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(path.join(r.drop, FEEDBACK_RECEIPT), JSON.stringify({ hand_over: handOverId(handedOver), ...answer }));
    rmSync(file);
  };
  const TAKEN = { taken: true, pr: 7, head: pull.head, base: 'main', items: 1, decided_by: 'human' };
  const gate = taking(TAKEN);
  const read = run(t, r, ['diff', '7'], {}, { ...ISSUE, gh: pull.gh() });
  assert.equal(read.code, 0, read.err.join('\n'));
  const [diff] = read.out;
  // No diff named, or not the file diff wrote: nothing says what was read, so nothing is handed over.
  const unread = (why, ...named) => {
    const refused = run(t, r, ['record', '7', '--items', items, ...named], {}, { ...ISSUE, pause: gate, clock: () => 0 });
    assert.deepEqual([refused.code, handedOver], [3, null], refused.err[0]);
    assert.match(refused.err[0], why);
  };
  unread(/^aidrian pr product-feedback: --diff names the diff that was read: run aidrian pr product-feedback diff 7/u);
  const NOT_WRITTEN = /is no diff of #7 as diff wrote it in this attempt's drop folder/u;
  const whole = readFileSync(diff, 'utf8');
  const outside = path.join(r.top, 'state/tmp', path.basename(diff));
  const renamed = path.join(r.drop, path.basename(diff).replace(pull.head, pull.later));
  for (const file of [outside, renamed]) {
    writeFileSync(file, whole);
    unread(NOT_WRITTEN, '--diff', file);
  }
  unread(NOT_WRITTEN, '--diff', path.join(r.drop, 'none.patch'));
  // The same bytes under the same name through a linked folder, and where `..` after a link lands outside the drop folder.
  mkdirSync(path.join(path.dirname(outside), 'sub'));
  symlinkSync(path.dirname(outside), path.join(r.drop, 'linked'));
  symlinkSync(path.join(path.dirname(outside), 'sub'), path.join(r.drop, 'sub'));
  for (const way of ['linked', 'sub/..']) {
    const file = `${r.drop}/${way}/${path.basename(diff)}`;
    assert.equal(readFileSync(file, 'utf8'), whole);
    unread(NOT_WRITTEN, '--diff', file);
  }
  // Its own name over a link to the same bytes, and over an edited patch.
  rmSync(diff);
  symlinkSync(outside, diff);
  unread(NOT_WRITTEN, '--diff', diff);
  rmSync(diff);
  writeFileSync(diff, whole.replace('+two', '+six'));
  unread(NOT_WRITTEN, '--diff', diff);
  writeFileSync(diff, whole);
  // Another repository's URL, or another number, names another pull request than the one read.
  for (const [pr, why] of [['https://github.com/other/notes/pull/7', /github\.com\/other\/notes is not the repository/u], ['https://example.com/acme/notes/pull/7', /example\.com\/acme\/notes is not the repository/u], ['8', /is no diff of #8/u]]) {
    const other = run(t, r, ['record', pr, '--items', items, '--diff', diff], {}, { ...ISSUE, pause: gate, clock: () => 0 });
    assert.equal(other.code, 3, pr);
    assert.match(other.err[0], why);
    assert.equal(existsSync(path.join(r.drop, FEEDBACK_DROP)), false, pr);
  }
  assert.equal(handedOver, null);
  // The branch moves after the diff, and a later diff reads it: the hand-over still names what was read.
  assert.equal(run(t, r, ['diff', '7'], {}, { ...ISSUE, gh: pull.gh({ headRefOid: pull.later }) }).code, 0);
  const taken = run(t, r, ['record', URL7, '--items', items, '--diff', diff], {}, { ...ISSUE, pause: gate, clock: () => 0 });
  assert.equal(taken.code, 0, taken.err.join('\n'));
  assert.match(taken.out.join('\n'), /the run's gate recorded the product-manager read of #7/u);
  // Just what the gate keeps, so the items file's own `by` is gone.
  const verdict = { decision: 'fix-now', reason: null, issue: null, url: null, doc: null };
  assert.deepEqual({ ...handedOver, at: null }, {
    run: 'launch', key: 'ENG-1', attempt: 1, pr: 7, repository: 'github.com/acme/notes', head: pull.head, base: 'main', at: null,
    items: [{ source: 'product-manager', title: 'The list loses its filter', kind: 'defect', verdict }], rechecks: [], none_found: false,
  });
  assert.deepEqual([taken.calls, taken.writes], [[], []], 'no forge call');
  assert.equal(existsSync(path.join(r.dir, 'state', 'product-feedback')), false, 'no record written');
  // More than the gate reads is refused before anything is written, its size in bytes as written.
  const long = Array.from({ length: 50 }, (_, index) => ({ source: 'product-manager', title: `${index} ${'語'.repeat(190)}`, kind: 'minor', verdict: { decision: 'defer', reason: '語'.repeat(300) } }));
  const large = run(t, r, ['record', '7', '--items', itemsFile(r, long, 'long.json'), '--diff', diff], {}, { ...ISSUE, pause: gate, clock: () => 0 });
  assert.equal(large.code, 3);
  assert.match(large.err[0], /product-feedback\.json would be \d+ bytes, over the 65536 the run's gate reads, so nothing was written/u);
  assert.equal(existsSync(path.join(r.drop, FEEDBACK_DROP)), false);
  // A gate that refuses, one that leaves another hand-over's receipt or one that is not whole, and one that never comes.
  const none = (pause, clock = () => 0) => run(t, r, [...NONE_FOUND, '--diff', diff], {}, { ...ISSUE, pause, clock });
  const refused = none(taking({ taken: false, why: 'pull request #7 is not from the issue\'s branch' }));
  assert.deepEqual([refused.code, refused.err[0]], [3, 'aidrian pr product-feedback: the run\'s gate refused the read: pull request #7 is not from the issue\'s branch']);
  for (const answer of [{ ...TAKEN, hand_over: handOverId(handedOver) }, { taken: true }, { taken: false }]) {
    const unanswered = none(taking(answer));
    assert.deepEqual([unanswered.code, /left no receipt of it/u.test(unanswered.err[0])], [3, true], unanswered.err[0]);
  }
  let now = 0;
  const late = none((ms) => { now += ms; }, () => now);
  assert.equal(late.code, 3);
  assert.match(late.err[0], /has not taken it in within 120 seconds/u);
  assert.ok(now >= HANDOVER_WAIT);
  // The walk is the Human's: a persona item or a report is refused before anything is written.
  rmSync(path.join(r.drop, FEEDBACK_DROP), { force: true });
  for (const argv of [['record', '7', '--report', REPORT], ['record', '7', '--items', itemsFile(r, [{ audit_key: key(REPORT, 'F1') }], 'walk.json')]]) {
    const walk = run(t, r, argv, {}, { ...ISSUE, pause: gate, clock: () => 0 });
    assert.equal(walk.code, 3, argv.join(' '));
    assert.match(walk.err[0], /the persona walk is the Human's/u);
    assert.equal(existsSync(path.join(r.drop, FEEDBACK_DROP)), false);
  }
});

test('in an issue session, diff writes git\'s diff of the two commits gh names in one file in the drop folder, after what it is of', (t) => {
  const r = attemptRepo(t);
  const pull = pullCommits(r);
  const read = (view) => run(t, r, ['diff', '7'], {}, { ...ISSUE, gh: pull.gh(view) });
  const result = read();
  assert.deepEqual([result.code, result.err], [0, []]);
  const [file] = result.out;
  assert.equal(path.dirname(file), r.drop);
  assert.match(path.basename(file), new RegExp(`^product-feedback-${pull.head}-[0-9a-f]{64}\\.patch$`, 'u'));
  assert.equal(readFileSync(file, 'utf8'), pull.whole(pull.head));
  assert.match(pull.whole(pull.head), /^-one\n\+two$/mu);
  assert.deepEqual(readdirSync(r.drop), [path.basename(file)], 'one file alone');
  assert.equal(existsSync(path.join(r.dir, 'state', 'product-feedback')), false);
  // Main moving on changes nothing; a push, or the same head against another base branch, is another diff in a file of
  // its own, so what was read stays.
  assert.deepEqual(read({ baseRefOid: pull.moved }).out, [file]);
  for (const [view, whole] of [[{ headRefOid: pull.later }, pull.whole(pull.later)], [{ baseRefName: 'release' }, pull.whole(pull.head, 'release')]]) {
    const [other] = read(view).out;
    assert.notEqual(other, file);
    assert.equal(readFileSync(other, 'utf8'), whole);
  }
  assert.equal(readFileSync(file, 'utf8'), pull.whole(pull.head));
  // The branch moves once gh has named the two commits: the file is of those two all the same.
  let views = 0;
  const moving = run(t, r, ['diff', '7'], {}, { ...ISSUE, gh: (args) => pull.gh((views += 1) > 1 ? { headRefOid: pull.later } : {})(args) });
  assert.deepEqual([moving.out, views], [[file], 1]);
  // A view with no base commit is no pair to diff: nothing is written, and the forge's diff is not asked for instead.
  const before = readdirSync(r.drop);
  const none = read({ baseRefOid: null });
  assert.deepEqual([none.code, /gh gave null and "[0-9a-f]{40}" as its base and head/u.test(none.err[0])], [3, true], none.err[0]);
  assert.deepEqual(readdirSync(r.drop), before);
});
