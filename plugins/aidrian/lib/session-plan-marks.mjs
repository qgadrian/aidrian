// The plans a session marked: `plans.jsonl` in its session folder (lib/session-folder.mjs APPENDED_FILES), one row
// `{ at, kind: "plan", plan }` for each `aidrian plan set` or `aidrian plan record` that exited 0 (lib/plan-cli.mjs),
// `plan` the plan's file name in the state folder's `plans/`. Display data only: nothing reads it yet, and no hook,
// gate, skill, or agent decides anything from it. docs/project-folder.md#marking-a-plan. This file names no host: the
// caller gives the session its host named.

import { hasHidden } from './hidden-text.mjs';
import { sessionFolder } from './session-folder.mjs';
import { appendRows } from './session-rows.mjs';

export const PLANS = 'plans.jsonl';
export const PLANS_MAX_BYTES = 16 * 1024;
const PLAN_KEYS = ['at', 'kind', 'plan'];

// A plan's file name as the plans folder holds it: a `.md` name of one path part, within 255 bytes, with no hidden
// character, so a row never names a path or drives a terminal.
const isPlanName = (name) => typeof name === 'string' && name.endsWith('.md') && !/[/\\]/u.test(name)
  && Buffer.byteLength(name) <= 255 && !hasHidden(name);

// Whether `row` is a plan row of the shape the writer writes, every field checked: `at` an ISO time, `kind` "plan",
// `plan` a plan's file name, and no other key.
export const isPlanRow = (row) => row !== null && typeof row === 'object' && !Array.isArray(row)
  && Object.keys(row).length === PLAN_KEYS.length && PLAN_KEYS.every((key) => Object.hasOwn(row, key))
  && row.kind === 'plan' && typeof row.at === 'string' && Number.isFinite(Date.parse(row.at)) && isPlanName(row.plan);

// Appends the row of the plan `plan`, a file name, to the plans record of `session` under the state folder `state`,
// whose folder resolves inside none of `checkouts`, through sessionFolder and appendRows with no key: every mark is
// written. Returns whether it wrote. Never throws.
export function recordPlanMark({ state, checkouts, session, plan, now = new Date() }) {
  try {
    const row = { at: now.toISOString(), kind: 'plan', plan };
    if (!isPlanRow(row)) return false;
    const folder = sessionFolder(state, session, { checkouts });
    return folder !== null && appendRows(folder, PLANS, [row], { maxBytes: PLANS_MAX_BYTES });
  } catch {
    return false;
  }
}
