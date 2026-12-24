// The fixture of the tests of full autonomy's stand-in at the round cap (round-cap-filed, round-cap-filed-merge,
// round-cap-filed-holds, round-cap-filed-routes, full-autonomy-run-cap): a review of #7 stopped at its round limit on HEAD
// with a medium and a low finding open, the follow-up issue that files them, the comment that names the stand-in, and the
// gate and the merge guard over a fake forge.

import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { sessionIdentity } from '../plugins/aidrian/lib/hosts/index.mjs';
import { runAutoMerge } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { commentBody, ROUND_CAP_FILED, SUBSTITUTE_LABEL } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { check as mergeCheck } from '../plugins/aidrian/lib/rules/github/merge-review.mjs';
import { CHECKS, HEAD, OLD, SESSION, TEAM, card, cliForge, configOf, trailOf } from './merge-trust-fixture.mjs';

export const URL = 'https://github.com/acme/notes/pull/7';
export const ISSUE_URL = 'https://github.com/acme/notes/issues/9';
export const T0 = '2026-11-18T09:00:00.000Z';
export const FILED = '2026-11-18T09:20:00Z';
export const LATER = '2026-11-18T09:30:00.000Z';
export const BOT = 'chatgpt-codex-connector[bot]';
export const team = (extra = {}) => configOf({ github: { ...CHECKS, autoMerge: TEAM, reviewer: BOT }, autonomy: { full: { allow: true } }, review: { record: 'local' }, ...extra });

// Each finding at its own place, with its own title, so no two are twins (findings.mjs twinMatch).
export const finding = (id, severity, over = {}) => ({ id, title: `issue${id.replace(/\W/gu, '')}`, file: 'src/a.js', line: 10 * Number(id.split('-')[1]), severity, pass: 'agent:code-reviewer', ...over });
export const OPEN = [finding('R2-1', 'medium'), finding('R2-2', 'low')];
export const IDS = OPEN.map((each) => each.id);
// The cause of a cap on HEAD whose only stops are `findings` (run.mjs capCause).
export const capOf = (findings) => {
  const items = findings.map(({ id, severity, security }) => ({ id, severity, ...(security ? { security } : {}), pass: 'agent:code-reviewer', stage: 'local', reviewer: 'agent:code-reviewer' }));
  return { head: HEAD, reviewed: HEAD, items, counted: items.length, itemized: true, unrun: [], waiting: [], unsigned: [], flows: [], tests_removed: [], checks_failing: 0, bot: false, human: [] };
};
// The review of HEAD stopped at its round limit with `findings` open, and, with `entry`, the stand-in recorded for it.
// Each finding is copied: a write marks the twins of a high finding security in place.
export const capped = (given = OPEN, { entry = null, earlier = [] } = {}) => (state) => {
  const findings = given.map((each) => ({ ...each }));
  if (earlier.length) state.rounds.push({ head: OLD, at: '2026-11-18T08:00:00.000Z', open: earlier.length, findings: earlier.map((each) => ({ ...each })) });
  state.rounds.push({ head: HEAD, at: T0, open: findings.length, findings });
  state.outcome = { status: 'round_limit', head: HEAD, at: T0, cap: capOf(findings) };
  state.signoffable = { head: HEAD, flows: [] };
  if (entry) state.substitutes = [entry];
};
// What files the findings `ids` of pull request `pr` of `repo` in the Human's place: `entry`, the record's; `issue`, the
// follow-up issue #9; and `comment`, the one that names the stand-in, as the review trail gives it: by the gh user, as
// the writer posted it.
export function filing({ repo = 'acme/notes', pr = 7, ids = IDS } = {}) {
  const [issue, url] = [`${repo}#9`, `https://github.com/${repo}/issues/9`];
  return {
    entry: { kind: ROUND_CAP_FILED, head: HEAD, issue, url, findings: ids, comment: 101, by: 't', session: null, at: LATER },
    issue: { number: 9, state: 'open', title: 'Follow-up of the review', body: `What the review of #${pr} left open: ${ids.join(' and ')}.`, url, change: false, created: FILED, labels: [SUBSTITUTE_LABEL] },
    comment: { id: 101, login: 'adrian', bot: false, association: 'OWNER', at: LATER, editors: ['adrian'], editsComplete: true, body: commentBody({ head: HEAD, issue, url, ids }) },
  };
}
export const { entry: ENTRY, issue: ISSUE, comment: COMMENT } = filing();
export const passedTrail = (r, comments = [card(), COMMENT]) => trailOf(r.text, { comments });

export const optIn = (r, enabled) => {
  writeFileSync(path.join(r.dir, '.aidrian.local.json'), JSON.stringify({ github: { autoMerge: 'on' }, autonomy: { full: { enabled } } }));
  return projectAt(r.dir);
};

// A merge that names the capped head, and the route to the stand-in a refusal names.
export const NAMED = `gh pr merge 7 --squash --match-head-commit ${HEAD}`;
export const ROUTE = `run \`aidrian pr file-findings 7 --issue <issue> --head ${HEAD}\``;

// The gate over the fixture's forge, with config `text` on both branches, `trail` as the review trail, and `files` the
// changed paths; `unattended` whether no Human attends. The host confirms a judge's dispatch, as Claude Code's does.
export const CONFIRMS = { name: 'claude-code', capabilities: { mergeGuard: true, judgeDispatch: true } };
// `session` is the one this process's environment names, as a real run's is, and the fixture's only when it names none:
// a case that arranges a session id in the environment, such as a residual brief's reservation, must be gated as that
// session, while the gate refuses a caller whose id it cannot read at all (pr-auto-merge.mjs, the `host` row).
export function attendedGate(t, project, { text, trail, files = ['src/app.js'], unattended = false, comment = null, over = {}, session = sessionIdentity(process.env).session ?? SESSION }) {
  const out = [];
  t.mock.method(console, 'log', (line) => out.push(line));
  t.mock.method(console, 'error', () => {});
  const forge = { ...cliForge(text, { trail, files }).forge, issue: (name, n) => (name === 'acme/notes' && n === 9 ? ISSUE : null), ...(comment ? { comment } : {}), ...over };
  const code = runAutoMerge(['7', '--json'], project, { forge, unattended: () => unattended, held: () => (unattended ? { root: project.root } : null), runHost: CONFIRMS, session });
  t.mock.restoreAll();
  // An error (exit 3) prints its line to stderr and nothing here.
  return { code, result: out.length ? JSON.parse(out.join('\n')) : {} };
}

// The merge guard in a session a Human attends, its forge reads through `forge` (the waiver's seam).
export const guard = (r, command, forge) => {
  const at = Date.now();
  return mergeCheck(command, { cwd: r.dir, env: {}, input: {}, viewPr: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', url: URL }), waiverForge: () => forge, startedAt: at, now: () => at });
};
export const guardForge = (trail) => ({
  change: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', url: URL }),
  reviewTrail: () => trail,
  issue: (name, n) => (name === 'acme/notes' && n === 9 ? ISSUE : null),
});
