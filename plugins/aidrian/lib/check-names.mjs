// How one entry of a check list in config.json `github` (`requiredChecks`, `conditionalChecks`,
// `ignoreCancelledChecks`) names a check. An entry is a part of a check's name, so one entry covers every row a matrix
// reports (`e2e` covers `e2e shard 1`); an entry written with a leading `=` is the whole name instead.
//
// The whole-name form exists because a repository's aggregate gate carries the name of the jobs it aggregates: with the
// shards `🎭 E2E Shard 1/6` … `6/6` and `🎭 E2E Report` beside it, the part `🎭 E2E` names all eight rows, so requiring
// the gate would require each shard's own SUCCESS (`conditionalChecks` cannot exempt a required check), and any one of
// the eight passing would count as the gate having passed. `=🎭 E2E` names the gate and nothing else.
// A check whose own name starts with `=` is named by any part of it that does not.
//
// Every reader of a check name in config.json uses this, so a project's entry means the same thing to each: the verdict
// over a head's check rows (pr-checks.mjs), the runner check's reading of which workflow job a required check may come
// from (forges/github-runners.mjs), and the review's evidence step, which filters a head's rows by the `checks` of the
// flows a change touches before judging them (review/stages.mjs). A new reader joins them rather than matching by hand:
// a raw `includes` reads a `=` entry as a part, which matches no row at all and so reads as a check that never reported.

const WHOLE = '=';

// The whole name an entry asks for, or null when the entry is a part of a name.
export const wholeName = (entry) => (typeof entry === 'string' && entry.startsWith(WHOLE) ? entry.slice(WHOLE.length) : null);

// Whether the check name `name` is the one `entry` names.
export function namesCheck(name, entry) {
  if (namesNothing(entry)) return false;
  const whole = wholeName(entry);
  return whole === null ? String(name).includes(entry) : String(name) === whole;
}

// Whether `entry` names no check at all, so every reader refuses it in the same place and by the same rule: anything
// that is not a string, a part that is empty or whitespace (which once matched every check and now matches none), and a
// whole name that is empty or whitespace, `=` and `= ` alike. A name is matched as written; only this check trims, so
// an entry is refused for naming nothing rather than quietly turned into another name.
export const namesNothing = (entry) => typeof entry !== 'string' || entry.trim() === '' || (wholeName(entry) ?? 'x').trim() === '';
