// Read-only pause accounting shared by limit enforcement and checkpoint hooks. No result or run-gate imports.
const iso = (now) => new Date(now).toISOString();
const timeOf = (text) => (typeof text === 'string' ? Date.parse(text) : Number.NaN);

// The `limit` rows of the run `found` (project-run.mjs readRun), in order.
export const limitRows = (found) => found.rows.filter((row) => row.event === 'limit' && Number.isInteger(row.wait) && row.wait >= 1
  && Number.isFinite(timeOf(row.until)) && Number.isFinite(timeOf(row.at)));

// When each lifted pause of the run `found` was lifted, by its `wait` number: the time of its first `lifted` row.
export function liftTimes(found) {
  const times = new Map();
  for (const row of found.rows) {
    const at = row.event === 'lifted' && Number.isInteger(row.wait) ? timeOf(row.at) : Number.NaN;
    if (Number.isFinite(at) && !times.has(row.wait)) times.set(row.wait, at);
  }
  return times;
}

// The run's pauses, by their `wait` number: [{ wait, begin, end, key, kind }], `begin` its first row's time and `end` the
// latest `until` any of its rows set, or the time it was lifted, if sooner, `key` and `kind` those of the row that set
// that `until`.
export function pauses(found) {
  const byWait = new Map();
  for (const row of limitRows(found)) {
    const was = byWait.get(row.wait);
    const begin = Math.min(was?.begin ?? Infinity, timeOf(row.at));
    const later = !was || timeOf(row.until) > was.end;
    byWait.set(row.wait, later ? { wait: row.wait, begin, end: timeOf(row.until), key: row.key, kind: row.kind } : { ...was, begin });
  }
  const lifts = liftTimes(found);
  return [...byWait.values()].map((each) => ({ ...each, end: Math.min(each.end, lifts.get(each.wait) ?? Infinity) }));
}

// The pause on the run `found` at `now`: { until, key, kind, wait } of the pause that lasts longest, while it lasts, or
// null. A lifted pause never lasts, even read at a `now` before its lift, so no limit joins it.
export function pauseOf(found, now) {
  const lifts = liftTimes(found);
  const longest = pauses(found).filter((each) => each.end > now && !lifts.has(each.wait)).sort((a, b) => b.end - a.end)[0];
  return longest ? { until: iso(longest.end), key: longest.key, kind: longest.kind, wait: longest.wait } : null;
}

// How long the run `found` was paused between `from` and `to`, in milliseconds, with pauses that overlap counted once.
export function pausedTime(found, from, to) {
  const spans = pauses(found).map((each) => [Math.max(each.begin, from), Math.min(each.end, to)]).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
  let total = 0;
  let reach = from;
  for (const [a, b] of spans) {
    const start = Math.max(a, reach);
    if (b > start) total += b - start;
    reach = Math.max(reach, b);
  }
  return total;
}
