// The fixture of the tests of full autonomy's security stand-in (security-filed, security-filed-writer,
// security-filed-merge): the residual fixture's review of #7 on HEAD, with security findings that hold the merge, a
// security-engineer judge, the issue labelled `security`, and the head's tree as git would give it.

import { spawnSync } from 'node:child_process';

import { stubGitSpawn } from '../plugins/aidrian/lib/git.mjs';
import { residualComment, SECURITY } from '../plugins/aidrian/lib/review/residual-filed.mjs';
import { SUBSTITUTE_LABEL } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { HEAD } from './merge-trust-fixture.mjs';
import { COMMENT as RESIDUAL_COMMENT, FILES, gitReads, ISSUE as RESIDUAL_ISSUE, standIn, tableAccepted } from './residual-filed-fixture.mjs';
import { ISSUE_URL } from './round-cap-filed-fixture.mjs';

export const SECURITY_JUDGE = 'judge-sec';
// A low finding marked security that the late-round rule accepted.
export const lateLow = (id = 'R2-1', over = {}) => tableAccepted(id, 'low', { security: true, accepted_by: 'late-round', ...over });
// A fix_now finding a residual line of the body accepted, marked security since.
export const bodyMarked = (id = 'R2-1', severity = 'medium') => tableAccepted(id, severity, { security: true, disposition: 'fix_now', accepted_by: 'residual' });

export const CITATION = { file: 'src/a.js', line: 1, quote: 'export const a = 1;' };
// The verdict the brief asks for, each finding answered with `answer`, read off the brief's own template, as text.
export const answering = (answer) => (brief) => {
  const template = JSON.parse(brief.split('\n').find((line) => line.startsWith('{"head"')));
  return JSON.stringify({ ...template, residuals: template.residuals.map(({ id, hash }) => ({ id, hash, reason: 'only an operator reaches it', ...answer })) }, null, 2);
};
export const acceptable = answering({ verdict: 'acceptable', citation: CITATION });

export const ISSUE = { ...RESIDUAL_ISSUE, title: 'Security follow-up of #7', labels: [SUBSTITUTE_LABEL, 'security'] };
// The whole text an issue of these findings holds where the repository does not read as private, as the docs give it.
export const fixedText = (ids = ['R2-1']) => ({ title: 'Follow-up of the review of #7', body: `The review of #7 left these findings unfixed: ${ids.join(', ')}. What they say stays in the local review record, because this repository does not read as private.` });
export const commentOf = (ids = ['R2-1'], id = 101) => ({ ...RESIDUAL_COMMENT, id, body: residualComment({ head: HEAD, issue: 'acme/notes#9', url: ISSUE_URL, ids, kind: SECURITY }) });

// The security stand-in recorded, its brief printed and its judge run first.
export const secure = (t, r, project, trail, over = {}) => standIn(t, r, project, trail, { report: acceptable, issue: ISSUE, flags: ['--security'], agent: 'aidrian:security-engineer', judge: SECURITY_JUDGE, ...over });

// Git as it is, each answer kept, but for HEAD, a commit no test repository holds, which `head()`, its files by path, answers.
export function answerHead(t, head = () => FILES) {
  const answers = new Map();
  const done = (stdout, options) => ({ status: 0, signal: null, stdout: options.encoding === 'utf8' ? stdout.toString('utf8') : stdout, stderr: '' });
  stubGitSpawn((program, args, options) => {
    if (args.includes('ls-tree') && args.includes(HEAD)) return done(Buffer.from(gitReads({ files: head() }).tree(HEAD).map(({ path, oid, mode }) => `${mode} blob ${oid}\t${path}\0`).join('')), options);
    const shown = args.includes('show') ? args.find((arg) => arg.startsWith(`${HEAD}:`)) : undefined;
    if (shown) return done(Buffer.from(head()[shown.slice(HEAD.length + 1)]), options);
    const key = JSON.stringify([options.cwd, args]);
    const answer = answers.get(key) ?? spawnSync(program, args, options);
    if (!answer.error) answers.set(key, answer);
    return answer;
  });
  t.after(() => stubGitSpawn());
}
