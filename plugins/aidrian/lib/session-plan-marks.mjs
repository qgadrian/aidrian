// The plans a session marked: `plans.jsonl` in its session folder (lib/session-folder.mjs APPENDED_FILES), one row
// `{ at, kind: "plan", plan }` for each plan an `aidrian plan set` or `aidrian plan record` that exited 0 marked first (lib/plan-cli.mjs),
// and one more beside it after a clock set back (recordPlanMark), `plan` the plan's file name in the state folder's
// `plans/`. Display data only: the `progress` section of `aidrian session snapshot` reads it, through markedGroups,
// and no hook, gate, skill, or agent decides anything from it.
// docs/project-folder.md#marking-a-plan, docs/handoff.md#plan-progress. This file names no host: the caller gives the
// session its host named.

import { hasHidden } from './hidden-text.mjs';
import { sessionFolder } from './session-folder.mjs';
import { appendRows, parsed } from './session-rows.mjs';

export { MAX_MEMBERS } from './session-family.mjs';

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
// whose folder resolves inside none of `checkouts`, through sessionFolder and appendRows. A plan the record already
// holds a row of, dated at or before `now`, is not written again: the reader keeps one name a plan, and a handoff's
// cutoff asks only whether a row of it is dated at or before the hop, which the first row answers. So while the clock
// runs forward the record holds one row a plan, its first, and marking one plan again and again never fills the file
// and compacts another plan's mark away. A row dated after `now`, as a clock set back leaves, holds no mark: the
// snapshot hides it while it is more than 60 seconds ahead of the snapshot's clock (session-links.mjs AHEAD_MS), and
// an ancestor's cutoff drops it once it is dated after that ancestor's hop, at any distance. So a second row of the plan
// is written beside it, and that append, like any, can compact the record when it reaches PLANS_MAX_BYTES.
// Returns whether the record holds the mark. Never throws.
export function recordPlanMark({ state, checkouts, session, plan, now = new Date() }) {
  try {
    const row = { at: now.toISOString(), kind: 'plan', plan };
    if (!isPlanRow(row)) return false;
    const folder = sessionFolder(state, session, { checkouts });
    let held = false;
    const select = (lines, given) => {
      held = lines.some((line) => {
        const each = parsed(line);
        return isPlanRow(each) && each.plan === plan && Date.parse(each.at) <= now.getTime();
      });
      return held ? [] : given;
    };
    return folder !== null && (appendRows(folder, PLANS, [row], { maxBytes: PLANS_MAX_BYTES, select }) || held);
  } catch {
    return false;
  }
}

// The marked candidate groups the `progress` section tries after the checkout and link groups (lib/session-plan-checkouts.mjs
// planCheckouts): the plans the session's own record and its family's name, then each handoff ancestor's handed-down
// rows, nearest first, as `rows`, the snapshot's rowReader, gives them, each read only as its group is pulled. A group
// is `{ marked, listed }`: `marked()` is the Set of plan file names its rows hold, one entry a name, null where the
// session's own file cannot be read, and `listed()` the checkouts `{ path, branch }` git lists, which a marked plan's
// review tie is taken from. No time orders the names: a row's `at` only cuts an ancestor's rows at its hop.
// `members` are the session ids of the session's family its caller names, as the OpenCode cockpit names the sessions
// it loaded (`--member`): their rows join the session's own in the first group, one family, each read through
// `rows.member`, so it passes the checks the session's own rows pass. A member that cannot be read names `progress` in
// `errors`, and the group holds the rows of those that could be.
export function* markedGroups(rows, listed, { members = [], errors = new Set() } = {}) {
  yield { marked: () => familyNames(rows, members, errors), listed };
  for (let index = 0; ; index += 1) {
    const group = rows.ancestor(index, PLANS);
    if (group === null) return;
    yield { marked: () => planNames(group), listed };
  }
}

const planNames = (group) => (group === null ? null : new Set(group.map((row) => row.plan)));

// The plan names of the session's own record and of each member's, null where the session's own cannot be read.
function familyNames(rows, members, errors) {
  const own = rows.own(PLANS);
  if (own === null) return null;
  const read = members.map((id) => rows.member(id, PLANS));
  if (read.includes(null)) errors.add('progress');
  return planNames([own, ...read.filter((group) => group !== null)].flat());
}
