import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

// Full autonomy's security stand-in (lib/review/residual-filed.mjs, its SECURITY kind, and lib/review/security-filed.mjs):
// which security findings it may stand for, what its verdict must hold, the citation code checks in the head's tree, the
// security flows whose files it never touches, and what the issue may show. security-filed-writer.test.mjs tests the
// command, and security-filed-merge.test.mjs the merge.

import { reviewProblem } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { securedKey, stepAcceptedHeld } from '../plugins/aidrian/lib/review/findings.mjs';
import { residualHash, residualsAt, RESIDUALS, SECURITY, verdictOf } from '../plugins/aidrian/lib/review/residual-filed.mjs';
import { fileableAtCap } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { fixedIssue, headProblem, issueProblem, securityFlowProblem } from '../plugins/aidrian/lib/review/security-filed.mjs';
import { emptyState } from '../plugins/aidrian/lib/review/state.mjs';
import { HEAD } from './merge-trust-fixture.mjs';
import { gitReads, received, tableAccepted } from './residual-filed-fixture.mjs';
import { capped, finding } from './round-cap-filed-fixture.mjs';
import { bodyMarked, CITATION, fixedText, lateLow } from './security-filed-fixture.mjs';

const stateOf = (...edits) => {
  const state = emptyState(7, 'acme/notes');
  for (const edit of edits) edit(state);
  return state;
};
const at = (kind, ...edits) => residualsAt(stateOf(...edits), HEAD, kind);
const ids = (scope) => (scope.ok ? scope.residuals.map((each) => `${each.id} ${each.peak}`) : scope.why);
const open = (over = {}) => finding('R2-1', 'medium', { security: true, body: 'What it breaks.', ...over });

test('the security kind takes a late low, a body acceptance marked since, and an open finding at the cap, each medium or lower at its peak', () => {
  assert.deepEqual(ids(at(SECURITY, received([lateLow()]))), ['R2-1 low']);
  assert.deepEqual(ids(at(SECURITY, received([bodyMarked()]))), ['R2-1 medium']);
  assert.deepEqual(ids(at(SECURITY, received([tableAccepted('R2-1', 'medium', { security: true })]))), ['R2-1 medium'], 'a table acceptance marked since');
  assert.deepEqual(ids(at(SECURITY, capped([open(), finding('R2-2', 'low')]))), ['R2-1 medium'], 'the rest is the cap`s own filing');
  const unmarked = (state) => {
    state.planNote = { passes: { 'agent:code-reviewer': { security: true } } };
  };
  assert.deepEqual(ids(at(SECURITY, capped([open({ security: undefined })]), unmarked)), ['R2-1 medium'], 'of a security pass, with no mark');

  const peaked = (severity) => (state) => state.rounds.unshift({ head: HEAD, open: 0, findings: [{ id: 'R2-1', severity }] });
  assert.match(ids(at(SECURITY, received([lateLow()]), peaked('high'))), /R2-1 was high at its peak, above medium/u, 'the peak only rises');
  assert.match(ids(at(SECURITY, capped([open()]), peaked('critical'))), /R2-1 was critical at its peak/u);
  assert.match(ids(at(SECURITY, received([lateLow()]), peaked('urgentish'))), /R2-1 has a severity of no known word/u);
  assert.match(ids(at(SECURITY, received([lateLow('R2-1', { body: undefined })]))), /holds no body of finding R2-1/u);
  assert.match(ids(at(SECURITY, capped([open(), finding('R2-2', 'high', { security: true, body: 'b' })]))), /R2-2 .*high/u, 'a high one beside it');
  assert.match(ids(at(SECURITY, capped([open()]), (state) => {
    state.outcome.cap.unrun = ['agent:ux'];
  })), /a pass that never reviewed it/u, 'a cap whose rest could not be filed spends no judge');
  assert.match(ids(at(SECURITY, capped([finding('R2-2', 'low')]), (state) => {
    state.passes = { 'agent:ux': { head: HEAD, list: [bodyMarked()] } };
  })), /a residual line of the body accepted/u, 'a body acceptance at the cap is the next step`s, or the Human`s');
  assert.match(ids(at(SECURITY, received([tableAccepted('R2-1')]))), /finding R2-1 is no security finding/u);
});

test('at the cap a round finding`s excerpt is never the report: the stand-in reads the pass`s whole body (R3-9 of pull request 1512)', () => {
  const whole = `${'What it breaks, and how to fix it. '.repeat(30)}`;
  const withPass = (state) => {
    state.passes = { 'agent:code-reviewer': { head: HEAD, list: [open({ body: whole })] } };
  };
  const scope = at(SECURITY, capped([open({ body: undefined, excerpt: whole.slice(0, 600) })]), withPass);
  assert.equal(scope.ok && scope.residuals[0].body, whole);
});

test('on a head that holds both kinds, each takes its own findings alone', () => {
  const both = received([tableAccepted('R2-1'), lateLow('R2-5')]);
  assert.deepEqual([ids(at(RESIDUALS, both)), ids(at(SECURITY, both))], [['R2-1 medium'], ['R2-5 low']]);
  // What one kind covers never covers the other's finding, nor the same id named by the other kind.
  const held = (...covered) => stepAcceptedHeld(stateOf(both), { covered: new Set(covered) }).map((each) => each.id);
  assert.deepEqual(held('R2-1', 'R2-5'), ['R2-5']);
  assert.deepEqual(held(securedKey('R2-5')), ['R2-1']);
  assert.deepEqual(held('R2-1', securedKey('R2-5')), []);
  const review = (state, covered) => reviewProblem(state, HEAD, {}, { accepts: () => true, covered });
  const marked = stateOf(received([bodyMarked()]));
  assert.match(review(marked, new Set(['R2-1'])), /marked security, so the merge waits for the Human/u);
  assert.equal(review(marked, new Set([securedKey('R2-1')])), null);
});

test('the cap`s own filing takes a security finding only once the security stand-in covers it, and never one above medium', () => {
  const covered = new Set([securedKey('R2-1')]);
  const cap = (findings, given = covered) => fileableAtCap(stateOf(capped(findings)), HEAD, { covered: given });
  assert.match(cap([open()], null).why, /finding R2-1 is marked security/u);
  assert.match(cap([open()], new Set(['R2-1'])).why, /finding R2-1 is marked security/u, 'a residual entry covers no security finding');
  assert.deepEqual(cap([open(), finding('R2-2', 'low')]), { ok: true, ids: ['R2-1', 'R2-2'] });
  assert.match(cap([open({ severity: 'high' })]).why, /finding R2-1 is high/u);
});

test('the verdict says "acceptable" with a citation, or it is a refusal: never "fixed", and never an acceptance with nothing to check', () => {
  const residuals = [{ id: 'R2-1', title: 't', file: 'f', line: 1, peak: 'low', body: 'b' }];
  const read = (answer) => verdictOf(JSON.stringify({ head: HEAD, record: 'r', residuals: [{ id: 'R2-1', hash: residualHash(residuals[0]), ...answer }] }), { head: HEAD, record: 'r', residuals, kind: SECURITY });
  assert.deepEqual(read({ verdict: 'acceptable', citation: CITATION }), { accepted: true, citations: [{ id: 'R2-1', ...CITATION }] });
  for (const verdict of ['fixed', 'accept', 'refuse', undefined]) assert.deepEqual(read({ verdict, citation: CITATION }), { refused: 'the judge refused finding R2-1' }, String(verdict));
  for (const citation of [undefined, 'src/a.js:1', { ...CITATION, line: 0 }, { ...CITATION, line: '1' }, { ...CITATION, file: undefined }, { ...CITATION, quote: ' ' }, { ...CITATION, quote: '});' }, { ...CITATION, quote: 'export\nconst' }]) {
    assert.match(read({ verdict: 'acceptable', citation }).refused, /gave no citation for finding R2-1 that can be checked/u, JSON.stringify(citation));
  }
});

test('a citation checks only where the quote stands on that line of a regular file of the head`s tree', () => {
  const files = { 'app/src/a.js': 'const a = 1;\r\nif (admin) return deny(user);\r\n', 'app/blob.bin': 'deny(user)\0', 'app/link.js': 'src/a.js', 'src/a.js': 'outside the project' };
  const plain = gitReads({ files });
  const reads = { ...plain, tree: (rev) => plain.tree(rev).map((each) => (each.path === 'app/link.js' ? { ...each, mode: '120000' } : each)) };
  const check = (citation, file = 'src/a.js') => headProblem({ reads, head: HEAD, prefix: 'app/', findings: [{ id: 'R2-1', file }], citations: citation ? [{ id: 'R2-1', file: 'src/a.js', line: 2, quote: 'return deny(user);', ...citation }] : [] });
  assert.equal(check({}), null);
  assert.equal(check({ quote: 'if (admin) return deny(user);' }), null, 'the whole line');
  for (const [name, citation, pattern] of [
    ['another line', { line: 1 }, /its file does not hold the quote on the line it names/u],
    ['a line past the end', { line: 40 }, /does not hold the quote on the line it names/u],
    ['text the file does not hold', { quote: 'return allow(user);' }, /does not hold the quote/u],
    ['a file that is not there', { file: 'src/b.js' }, /its file is no regular file at this head/u],
    ['a path out of the project', { file: '../src/a.js' }, /is no regular file/u],
    ['a link', { file: 'link.js' }, /is no regular file/u],
    ['a binary file', { file: 'blob.bin', line: 1, quote: 'deny(user)' }, /does not hold the quote/u],
    ['a quote too short to point anywhere', { quote: 'if' }, /fewer than 8 characters/u],
  ]) {
    assert.match(check(citation) ?? '', pattern, name);
    assert.doesNotMatch(check(citation), /\.js|\.bin|line \d/u, `${name}: a run may post this where it parks, so it shows no place`);
  }
  assert.match(check(null, 'link.js'), /the file of finding R2-1 is no regular file at this head/u);
  assert.match(check(null, 'gone.js'), /the file of finding R2-1 is no regular file/u);
  assert.throws(() => headProblem({ reads: { tree: () => { throw new Error('git cannot read'); } }, head: HEAD, prefix: '', findings: [] }), /git cannot read/u);
});

test('never in a file a security flow selects, by either branch`s config, whoever signs the flow', () => {
  const configOf = (flows, review = {}) => ({ review: { flows, ...review } });
  const named = { 'auth-security': { files: ['src/auth/**'] } };
  const required = { login: { files: ['src/auth/**'], require: ['agent:security-engineer'] } };
  const none = configOf({});
  const check = (policy, basePolicy = none, { file = 'src/auth/login.js', files = [], prefix = 'app/' } = {}) => securityFlowProblem({ findings: [{ id: 'R2-1', file }], policies: { policy, basePolicy }, files, prefix });
  assert.match(check(configOf(named)), /finding R2-1 is in a file of security flow auth-security \(it changes a file of the flow\), which only the Human lets merge/u);
  assert.match(check(none, configOf(required)), /security flow login/u, 'the base branch`s alone');
  assert.equal(check(configOf(named), none, { file: 'src/ui/button.js' }), null);
  assert.equal(check(configOf({ checkout: { files: ['src/**'], signoff: 'human' } })), null, 'a flow that is no security flow');
  assert.match(check(configOf({ 'auth-security': { added: ['token'] } }), none, { file: 'src/ui/button.js' }), /auth-security \(what selects it is the changed content/u);
  assert.match(check(configOf(named, { planCommand: 'node plan.mjs' }), none, { file: 'src/ui/button.js' }), /auth-security \(a command of the project's review may select it\)/u);
  const moved = { file: 'src/ui/login.js', files: [{ path: 'app/src/auth/login.js', changeType: 'DELETED' }] };
  assert.match(check(configOf(named), none, moved), /deletes or moves a file of security flow auth-security/u);
  assert.equal(check(configOf(named), none, { ...moved, files: [{ path: 'app/src/auth/login.js', changeType: 'MODIFIED' }] }), null);
});

test('unless the repository reads as PRIVATE, the issue holds exactly the text code builds: the pull request, the ids, and fixed words', () => {
  const asked = [];
  const fixed = (answer, ids = ['R2-2', 'R2-1']) => fixedIssue({ forge: { visibility: (...args) => {
    asked.push(args);
    return answer();
  } }, repo: 'acme/notes', host: 'github.com', pr: 7, ids });
  const unread = () => {
    throw new Error('no time left');
  };
  assert.equal(fixed(() => 'PRIVATE'), null);
  assert.deepEqual(asked, [['acme/notes', { host: 'github.com' }]], 'read on the pull request`s host');
  const text = fixedText(['R2-1', 'R2-2']);
  for (const [answer, read] of [[() => 'PUBLIC', true], [() => 'INTERNAL', true], [() => null, false], [unread, false]]) assert.deepEqual(fixed(answer), { ...text, read });
  const check = (issue, answer = () => 'PUBLIC') => issueProblem({ ref: 'acme/notes#9', ...text, ...issue }, fixed(answer));
  assert.equal(check({}), null);
  assert.equal(check({ title: ` ${text.title}`, body: `\r\n${text.body}\r\n` }), null, 'line endings and outer whitespace aside');
  for (const [name, issue] of [
    ['an excerpt', { body: `${text.body} The token is` }],
    ['a paraphrase', { body: `${text.body}\nAnyone can read another tenant by guessing an id.` }],
    ['a telling title', { title: 'Log leak of #7' }],
    ['another finding', { body: text.body.replace('R2-2', 'R2-3') }],
  ]) {
    assert.match(check(issue), /^issue acme\/notes#9 files a security finding on a repository that is not private, .*file one new open issue, with exactly the title "Follow-up of the review of #7" and the body "The review of #7 left these findings unfixed: R2-1, R2-2\./u, name);
    assert.match(check(issue, unread), /whether the repository is private could not be read/u, name);
    assert.equal(check(issue, () => 'PRIVATE'), null, name);
  }
});
