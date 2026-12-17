// The fixture of the tests of full autonomy's residual stand-in (residual-filed, residual-filed-merge): a review of #7
// that received its result on HEAD with a medium finding the disposition table accepted on its reviewer's axes, the
// judge's brief and its dispatch in the dispatch log, its handoff file, the follow-up issue, and the comment.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { appendEvent } from '../plugins/aidrian/lib/dispatch-log.mjs';
import { dispatchRow, outputHashes } from '../plugins/aidrian/lib/dispatch-rows.mjs';
import { residualComment, runFileResiduals } from '../plugins/aidrian/lib/review/residual-filed.mjs';
import { SUBSTITUTE_LABEL } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { HEAD } from './merge-trust-fixture.mjs';
import { CONFIRMS, ISSUE_URL, URL } from './round-cap-filed-fixture.mjs';

export const T0 = '2026-11-18T09:00:00.000Z';
export const SESSION = 'sess-1';
export const ENV = { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: SESSION };
export const JUDGE = 'judge-1';
export const sha256 = (text) => createHash('sha256').update(text).digest('hex');

// A finding the disposition table accepted on its reviewer's own axes.
export const tableAccepted = (id, severity = 'medium', over = {}) => ({
  id, title: `issue${id.replace(/\W/gu, '')}`, file: 'src/a.js', line: 10 * Number(id.split('-')[1]), severity, likelihood: 'rare', affects: 'internal',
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

// `aidrian pr file-residuals 7 ...args` in the test's process: { code, out } with its printed JSON.
export async function fileResiduals(t, project, args, { trail, issue = ISSUE, host = CONFIRMS, commentId = 101, docs = [{ path: 'docs/adr/0001-money.md', text: '# Money\n' }] } = {}) {
  const { forge, writes } = writerForge(trail, { issue, commentId });
  const log = t.mock.method(console, 'log', () => {});
  try {
    const code = await runFileResiduals(['7', ...args], project, loadConfig(project).config, { forge, repo: 'acme/notes', prefix: '', env: ENV, host, baseDocs: () => docs });
    return { code, out: JSON.parse(log.mock.calls.at(-1).arguments[0]), writes };
  } finally {
    log.mock.restore();
  }
}

// The judge's run, as the hooks log it: a fresh product-manager dispatched with `brief` by SESSION, and its stop after
// the stop hook wrote its last message, `verdict`, to its handoff file. `prompt` is the prompt the dispatch sent.
export function judged(project, { brief, handback, verdict, prompt = brief, at = Date.now() - 60_000 }) {
  const { config } = loadConfig(project);
  mkdirSync(path.dirname(handback), { recursive: true });
  writeFileSync(handback, `${JSON.stringify(verdict, null, 2)}\n`);
  appendEvent(project, config, dispatchRow({ session_id: SESSION, tool_name: 'Agent', tool_input: { subagent_type: 'aidrian:product-manager', description: 'Judge the residuals', prompt }, tool_response: { status: 'completed', agentId: JUDGE } }, { env: ENV, now: at }));
  appendEvent(project, config, { event: 'stop', ts: new Date(at + 1000).toISOString(), session_id: SESSION, agent_id: JUDGE, agent_type: 'aidrian:product-manager', output_sha256: outputHashes([handback]) });
}

// The verdict the brief asks for, accepting every residual it lists, read off the brief's own template.
export function acceptAll(brief) {
  const template = JSON.parse(brief.split('\n').find((line) => line.startsWith('{"head"')));
  return { ...template, residuals: template.residuals.map((each) => ({ ...each, verdict: 'accept', reason: 'no decision says otherwise' })) };
}

// The brief printed, the judge run, and the stand-in recorded: { brief, handback, entry }.
export async function standIn(t, r, project, trail, { verdict = acceptAll, commentId = 101, issue = ISSUE } = {}) {
  const { out } = await fileResiduals(t, project, ['--brief'], { trail, issue });
  judged(project, { brief: out.brief, handback: out.handback, verdict: verdict(out.brief) });
  const filed = await fileResiduals(t, project, ['--issue', '9', '--judge', JUDGE], { trail, commentId, issue });
  return { brief: out.brief, handback: out.handback, filed, read: () => readFileSync(out.handback, 'utf8') };
}
