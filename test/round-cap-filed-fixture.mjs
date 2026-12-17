// The fixture of the tests of full autonomy's stand-in at the round cap (round-cap-filed, round-cap-filed-merge): a
// review of #7 stopped at its round limit on HEAD with a medium and a low finding open, the follow-up issue that files
// them, and the comment that names the stand-in.

import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { commentBody, ROUND_CAP_FILED, SUBSTITUTE_LABEL } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { card, CHECKS, configOf, HEAD, OLD, TEAM, trailOf } from './merge-trust-fixture.mjs';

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
export const ENTRY = { kind: ROUND_CAP_FILED, head: HEAD, issue: 'acme/notes#9', url: ISSUE_URL, findings: IDS, comment: 101, by: 't', session: null, at: LATER };
export const ISSUE = { number: 9, state: 'open', title: 'Follow-up of the review', body: 'What the review of #7 left open: R2-1 and R2-2.', url: ISSUE_URL, change: false, created: FILED, labels: [SUBSTITUTE_LABEL] };
// The stand-in's comment as the review trail gives it: by the gh user, as the writer posted it.
export const COMMENT = { id: 101, login: 'adrian', bot: false, association: 'OWNER', at: LATER, editors: ['adrian'], editsComplete: true, body: commentBody({ head: HEAD, issue: 'acme/notes#9', url: ISSUE_URL, ids: IDS }) };
export const passedTrail = (r, comments = [card(), COMMENT]) => trailOf(r.text, { comments });

export const optIn = (r, enabled) => {
  writeFileSync(path.join(r.dir, '.aidrian.local.json'), JSON.stringify({ github: { autoMerge: 'on' }, autonomy: { full: { enabled } } }));
  return projectAt(r.dir);
};
