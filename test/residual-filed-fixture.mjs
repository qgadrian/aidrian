// The fixture of the tests of full autonomy's residual stand-in (residual-filed, residual-filed-merge,
// residual-filed-judge): a review of #7 that received its result on HEAD with a medium finding the disposition table
// accepted on its reviewer's axes, the base commit's decision records as git would give them, the judge's dispatch and
// stop in the dispatch log, the verdict file, the follow-up issue, and the comment.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { appendEvent } from '../plugins/aidrian/lib/dispatch-log.mjs';
import { dispatchRow, stopRow } from '../plugins/aidrian/lib/dispatch-rows.mjs';
import { stubGitSpawn } from '../plugins/aidrian/lib/git.mjs';
import { residualComment, runFileResiduals } from '../plugins/aidrian/lib/review/residual-filed.mjs';
import { SUBSTITUTE_LABEL } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { HEAD } from './merge-trust-fixture.mjs';
import { CONFIRMS, ISSUE_URL, URL } from './round-cap-filed-fixture.mjs';

// For a test file that changes no repository once merge-trust-fixture.mjs repo() made it: git itself answers each question
// the plugin asks about a folder once, and the same answer is given after that, since every run of the command asks for
// the same remotes, roots, and base config. It keeps the file within its child-process budget (docs/test-processes.md).
export function answerGitOnce() {
  const answers = new Map();
  stubGitSpawn((program, args, options) => {
    const key = JSON.stringify([options.cwd, args]);
    const answer = answers.get(key) ?? spawnSync(program, args, options);
    if (!answer.error) answers.set(key, answer);
    return answer;
  });
}

export const T0 = '2026-11-18T09:00:00.000Z';
// When the brief is issued, the judge starts, stops, and its dispatch row is written, and the stand-in is filed.
export const BRIEFED = Date.parse('2026-11-18T09:10:00.000Z');
export const STARTED = Date.parse('2026-11-18T09:12:00.000Z');
export const RETURNED = Date.parse('2026-11-18T09:14:00.000Z');
export const FILED_AT = Date.parse('2026-11-18T09:30:00.000Z');
export const SESSION = 'sess-1';
export const ENV = { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: SESSION };
export const JUDGE = 'judge-1';
export const BASE_OID = 'b'.repeat(40);
export const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const blobId = (text) => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex');

// A finding the disposition table accepted on its reviewer's own axes.
export const tableAccepted = (id, severity = 'medium', over = {}) => ({
  id, title: `issue${id.replace(/\W/gu, '')}`, body: `What ${id} breaks.`, file: 'src/a.js', line: 10 * Number(id.split('-')[1]), severity, likelihood: 'rare', affects: 'internal',
  state: 'accepted', disposition: 'accepted_residual', accepted_by: 'table', pass: 'agent:code-reviewer', ...over,
});
export const RESIDUALS = [tableAccepted('R2-1')];
export const IDS = ['R2-1'];

// The review of HEAD that received its result with `findings` in its pass's list, and, with `entry`, a stand-in recorded.
export const received = (findings = RESIDUALS, { entry = null } = {}) => (state) => {
  state.passes = { 'agent:code-reviewer': { head: HEAD, list: findings.map((each) => ({ ...each })) } };
  state.outcome = { status: 'received', head: HEAD, at: T0 };
  state.signoffable = { head: HEAD, flows: [] };
  if (entry) state.substitutes = [entry];
};

// The files of a commit, from the project root: an ADR, a doc with a decision marker no folder names, and code.
export const FILES = {
  'docs/adr/0001-money.md': '# Money\n',
  'docs/product/refunds.md': '<!-- aidrian:decision id=refunds status=confirmed class=pricing domain=product date=2026-01-01 -->\nRefunds take 14 days.\n',
  'src/a.js': 'export const a = 1;\n',
};
// The git reads of residual-filed.mjs gitDecisionReads over `files` at every commit, each a regular file, with `mentions`
// the files git grep finds the marker's text in: the same at each commit unless `at` gives a commit its own files.
export function gitReads({ files = FILES, at = {} } = {}) {
  const of = (rev) => at[rev] ?? files;
  return {
    tree: (rev) => Object.entries(of(rev)).map(([file, body]) => ({ path: file, oid: blobId(body), mode: '100644' })),
    mentions: (rev) => Object.entries(of(rev)).filter(([, body]) => body.includes('aidrian:decision')).map(([file]) => file),
    show: (rev, file) => Buffer.from(of(rev)[file]),
  };
}

export const ISSUE = { number: 9, state: 'open', title: 'Residuals of #7', body: 'Filed from #7: R2-1.', url: ISSUE_URL, change: false, created: '2026-11-18T09:20:00Z', labels: [SUBSTITUTE_LABEL] };
export const COMMENT = { id: 101, login: 'adrian', bot: false, association: 'OWNER', at: '2026-11-18T09:40:00Z', editors: ['adrian'], editsComplete: true, body: residualComment({ head: HEAD, issue: 'acme/notes#9', url: ISSUE_URL, ids: IDS }) };

// The forge of the writer: the pull request at HEAD, issue #9, the review trail `trail`, and what it wrote.
export function writerForge(trail, { issue = ISSUE, commentId = 101 } = {}) {
  const writes = { labels: [], comments: [] };
  const forge = {
    visibility: () => 'PRIVATE',
    pull: () => ({ author_association: 'MEMBER', base: { repo: { fork: false } } }),
    change: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', url: URL }),
    issue: (name, n) => (name === 'acme/notes' && n === 9 ? issue : null),
    reviewTrail: () => trail,
    addLabels: (name, n, labels) => writes.labels.push([n, labels]),
    postComment: (name, n, body) => {
      writes.comments.push(body);
      return { id: commentId };
    },
    conversationComments: () => [],
    editComment: () => {},
    viewer: () => 'adrian',
  };
  return { forge, writes };
}

// `aidrian pr file-residuals 7 ...args` in the test's process at `now`: { code, out, writes } with its printed JSON.
// `over` replaces methods of its forge, and `autonomy` the answer full autonomy gives.
export async function fileResiduals(t, project, args, { trail, issue = ISSUE, host = CONFIRMS, commentId = 101, reads = gitReads(), now = args.includes('--brief') ? BRIEFED : FILED_AT, env = ENV, autonomy, over = {} } = {}) {
  const { forge, writes } = writerForge(trail, { issue, commentId });
  const log = t.mock.method(console, 'log', () => {});
  try {
    const code = await runFileResiduals(['7', ...args], project, loadConfig(project).config, { forge: { ...forge, ...over }, repo: 'acme/notes', prefix: '', env, host, reads, autonomy, now: () => now });
    return { code, out: JSON.parse(log.mock.calls.at(-1).arguments[0]), writes };
  } finally {
    log.mock.restore();
  }
}

// The judge's run, as the hooks log it: a fresh product-manager dispatched with `prompt` (the brief unless given) by
// SESSION's main thread in the foreground, and its stop, through the stop row the hook writes, with `report` its final
// message. `stops` adds stops before the last, each sent back or not; `input` adds to the dispatch hook's payload, and
// `agent` names another agent than the product-manager.
export function judged(project, { brief, report, prompt = brief, stops = [], input = {}, agent = 'aidrian:product-manager', judge = JUDGE, started = STARTED, returned = RETURNED }) {
  const { config } = loadConfig(project);
  for (const [i, sentBack] of stops.entries()) {
    appendEvent(project, config, stopRow({ session_id: SESSION, agent_id: judge, agent_type: agent, last_assistant_message: 'draft' }, project, { now: started + i + 1, sentBackFor: sentBack ? ['evidence'] : [] }));
  }
  appendEvent(project, config, stopRow({ session_id: SESSION, agent_id: judge, agent_type: agent, last_assistant_message: report }, project, { now: returned - 1000 }));
  appendEvent(project, config, dispatchRow({ session_id: SESSION, tool_name: 'Agent', tool_input: { subagent_type: agent, description: 'Judge the residuals', prompt }, tool_response: { status: 'completed', agentId: judge, totalDurationMs: returned - started }, ...input }, { env: ENV, now: returned }));
}

// The verdict the brief asks for, accepting every residual it lists, read off the brief's own template, as text.
export function acceptAll(brief) {
  const template = JSON.parse(brief.split('\n').find((line) => line.startsWith('{"head"')));
  return JSON.stringify({ ...template, residuals: template.residuals.map((each) => ({ ...each, verdict: 'accept', reason: 'no decision says otherwise' })) }, null, 2);
}
export const refuseAll = (brief) => acceptAll(brief).replaceAll('"accept"', '"refuse"');

// The brief printed, the judge run returning `report(brief)`, its report written to a verdict file (`given(brief)` when
// the session hands another text), and the stand-in recorded, of the kind `flags` names, by `agent`: { brief, filed, file }.
export async function standIn(t, r, project, trail, { report = acceptAll, given = report, commentId = 101, issue = ISSUE, reads = gitReads(), flags = [], agent, judge = JUDGE, over } = {}) {
  const { out } = await fileResiduals(t, project, [...flags, '--brief'], { trail, issue, reads, over });
  judged(project, { brief: out.brief, report: report(out.brief), agent, judge });
  const file = path.join(r.root, 'verdict.json');
  writeFileSync(file, given(out.brief));
  const filed = await fileResiduals(t, project, [...flags, '--issue', '9', '--judge', judge, '--verdict-file', file], { trail, commentId, issue, reads, over });
  return { brief: out.brief, next: out.next, folder: out.folder, filed, file };
}
