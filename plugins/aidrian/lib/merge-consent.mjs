// The team's committed half of merge consent: `github.autoMerge.unattendedGrant`, and the four states a surface reports
// it in. The machine's switch is the other half and is unchanged by this module (config-local.mjs resolveAutoMerge).
//
// The key carries one field, `until`, and the grant is read from the forge's copies of the repository's default branch
// and the pull request's base, both, AND-ed, as `allow` is, never from the working copy: a branch cannot grant itself,
// and the pull request that adds the line is judged under the old policy. Where the two branches name different days,
// the earlier `until` holds, since each branch's value is a ceiling and the lower one binds.
//
// What the grant is: a review boundary. A reviewed commit put the line on both branches, and
// `github.autoMerge.unattendedGrant.until` is a [ceiling key](../../../docs/config.md#ceiling-keys), so a head that
// changes it from the base waits for the Human whatever `github.autoMerge.includePolicyFiles` says. What it is not: a
// record of who granted it. The commit that added the line carries the author and the date, which git and the pull
// request hold, so no field here restates either. What it rests on, which nothing here closes, is branch protection
// ([Merge trust](../../../docs/review.md#merge-trust)).
//
// The expiry reads this machine's clock alone: `now >= until`, with `until` the start of that day in UTC. This forge
// offers no current time, only server-set times of past events, so there is no second reading to take. Moving this
// machine's clock backwards needs root, a different uid, which makes the reading the strongest local one available: it
// can show a grant has lapsed, and can never show that one is still live.
//
// Presence permits and the expiry removes, so an absent, null or unreadable grant removes nothing a session had:
// nothing in this module turns an absent grant into a present one.

// The dotted name of the key, as a config error spells it.
const GRANT = 'github.autoMerge.unattendedGrant';

// The states, in the order this module decides them: a read that failed is never passed off as a value, and an absent
// value is never passed off as a lapse.
export const CONSENT_STATES = Object.freeze(['unreadable', 'none', 'lapsed', 'granted']);

// One branch's `until`, or null where the branch commits none. `config` is a whole config as a branch's read gives it
// (config.mjs configFromText), so an unset key reads as the default, null. pr-auto-merge.mjs registers this same leaf
// as a ceiling key, as one scalar: `CEILING_KEYS` compares by `JSON.stringify`, which reads two objects with the same
// fields in another key order as changed. That every field the schema takes under the key is registered, each as a
// scalar, is held by a case rather than by this sentence (test/merge-consent.test.mjs): a field added here later would
// otherwise fall outside the ceiling with nothing failing.
export const grantUntil = (config) => config?.github?.autoMerge?.unattendedGrant?.until ?? null;

// `text` as a sentence ends: the read's own words keep their punctuation and gain none.
const ended = (text) => (/[.!?]$/u.test(text) ? text : `${text}.`);

// The state of the team's committed grant for one pull request: { state, until, branches, failedRead, why }, with
// `state` one of CONSENT_STATES and `why` the sentence a surface prints. `reads` is branchPolicies' answer
// (pr-auto-merge.mjs) with the pull request's `repo` and `base`, so a caller spreads what it read already and this
// makes no forge call of its own. `now` is this machine's clock, in ms.
//
// `until` is the `until` that holds, null in every state but `granted` and `lapsed`; `branches` the branch names the
// grant was read from, one when the base is the default branch; `failedRead` the read that failed, else null.
export function mergeConsent({ repo, main, base, policy, basePolicy, policyErrors = [], baseErrors = [], unread = null }, { now = Date.now() } = {}) {
  const onBase = typeof base === 'string' && base !== '' && base !== main;
  const branches = onBase ? [main, base] : [main];
  const answer = (state, why, until = null, failedRead = null) => ({ state, until, branches, failedRead, why });
  // Two ways the read fails, both of them `unreadable` and neither of them an absent grant. A branch whose config.json
  // does not parse at all gives the whole defaults with no error of its own (pr-auto-merge.mjs unreadConfig), so the key
  // reads as unset although nothing of that branch was read; and a config error that names the key leaves that key
  // holding its default. Reporting either as `none` would pass a default off as the answer, and `none` says the team did
  // not commit it (docs/working-agreement.md#rules-for-every-change).
  const failed = unread ?? [...policyErrors, ...(onBase ? baseErrors : [])].find((each) => each.includes(`"${GRANT}`));
  if (failed) return answer('unreadable', `${GRANT} was not read: ${ended(failed)}`, null, failed);
  const where = onBase ? `${repo} ${main} and on ${base}` : `${repo} ${main}`;
  const read = onBase ? [[main, grantUntil(policy)], [base, grantUntil(basePolicy)]] : [[main, grantUntil(policy)]];
  const without = read.filter(([, until]) => until === null).map(([branch]) => branch);
  if (without.length) {
    return answer('none', `${GRANT} is not committed on ${repo} ${without.join(' and ')}; that is not a withdrawal, which is the machine file's word.`);
  }
  // Both branches commit a real day, so the earlier one is the earlier string: YYYY-MM-DD sorts by day.
  const until = read.map(([, each]) => each).sort()[0];
  if (now >= Date.parse(until)) {
    return answer('lapsed', `${GRANT}, committed on ${where}, sets until ${until}; this machine's clock reads ${new Date(now).toISOString()}, and so reads the grant as lapsed.`, until);
  }
  return answer('granted', `${GRANT} is committed on ${where}, and lapses on ${until}. Whoever granted it is read from the commit that added the line, not from here. The machine's switch is the other half, and it carries no issuer, no time, and no expiry.`, until);
}
