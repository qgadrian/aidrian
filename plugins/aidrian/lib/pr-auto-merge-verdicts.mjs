// The verdicts `aidrian pr auto-merge` printed in a call's output: [{ pr, path, plain?, route? }], one per verdict, where `path` is the
// changed file of a refusal that names one, else null (lib/pr-auto-merge.mjs runAutoMerge prints them). A verdict is a
// line that starts `auto-merge allowed for #<n> at <sha>`, then a comma, what followed the verdict (with --check, that the
// check merges nothing; without it, where GitHub holds the merge), and a colon, or `auto-merge off for #<n>: `,
// or `auto-merge on for #<n> at <sha>: `, an older plugin's pass, or, under --json, a line that is one object
// with a boolean `effective` and a whole-number `pr`. A refusal names a path when its sentence, the `why` of the object
// under `reason` "paths", opens `it changes "<path>",` as each refusal of pathsProblem that names a changed file does:
// a guarded path, a policy file, a file the gate reads its policy from, the release script, a start-loaded knowledge doc,
// and a file outside the project's folder. A refusal for a rename whose old path cannot be told, a file count, or any
// other reason names none. The lines after a refusal's first, and the object's `others`, list what else refuses
// (pr-auto-merge.mjs otherRefusals), and are no verdict.
// A --json refusal whose `route` files what holds the merge, `file-residuals` or `file-findings`, carries it as `route`,
// { kind, security, repo, named, head } (filingRoute), for the merge hand-back check (stop-handback.mjs mergeHandBack);
// no other verdict has one. `repo` is the object's `repo`, lower case, or null. A refusal in the plain form is `plain`: it
// prints no `route`, so it says nothing of one a --json refusal gave, and leaves that route standing.
// test/transcript.test.mjs builds those sentences from pathsProblem itself, so its wording and this reader stay in step.
// The `s` flag lets the sentence hold a line separator, such as U+2028 in a path, which `.` would stop at.
const GATE_LINE = /^auto-merge (on|allowed|off) for #(\d+)(?: at [0-9a-f]+[^:]*: |: )(.*)$/su;
// Candidate only, including JSON-escaped transcript content. The settled gate call remains the authority.
export const isGateRefusal = (text) => /auto-merge off for #|\\?"reason\\?"\s*:\s*\\?"paths\\?"|\\?"kind\\?"\s*:\s*\\?"file-(?:residuals|findings)\\?"/u.test(text);
const FILING = new Set(['file-residuals', 'file-findings']);
// A route keeps fields alone, never its command: the line may be any command's output in the call, and its text must
// not become a command the Stop hook recommends (stop-handback.mjs routeReason builds one from these). `security` is
// whether the command has `--security`; `named` its `--repo` as OWNER_NAME, null for none; `head` its `--head` as a full
// SHA, else null. A `--repo` that is no owner/name gives no route.
const OWNER_NAME = /^[\w.-]+\/[\w.-]+$/u;
const ownerName = (value) => (typeof value === 'string' && OWNER_NAME.test(value) && !/(?:^|\/)\.\.?(?:\/|$)/u.test(value) ? value.toLowerCase() : null);
function filingRoute({ effective, route, repo }) {
  if (effective || !FILING.has(route?.kind) || typeof route.command !== 'string') return null;
  const words = route.command.split(' ');
  const valueOf = (flag) => (words.includes(flag) ? words[words.indexOf(flag) + 1] ?? '' : null);
  const named = valueOf('--repo') === null ? null : ownerName(valueOf('--repo'));
  if (named === null && valueOf('--repo') !== null) return null;
  const head = /^[0-9a-f]{40}$/u.test(valueOf('--head') ?? '') ? valueOf('--head') : null;
  return { kind: route.kind, security: route.kind === 'file-residuals' && words.includes('--security'), repo: ownerName(repo), named, head };
}
const CHANGED_PATH = /^it changes ("(?:[^"\\]|\\.)*"),/u;
const changedPath = (why) => {
  const quoted = typeof why === 'string' ? CHANGED_PATH.exec(why)?.[1] : undefined;
  if (!quoted) return null;
  try {
    return JSON.parse(quoted);
  } catch {
    return null;
  }
};
export function gateVerdicts(output) {
  const verdicts = [];
  for (const line of output.split(/\r?\n/u)) {
    const plain = GATE_LINE.exec(line);
    if (plain) {
      const refused = plain[1] === 'off';
      verdicts.push({ pr: Number(plain[2]), path: refused ? changedPath(plain[3]) : null, ...(refused ? { plain: true } : {}) });
      continue;
    }
    if (!line.startsWith('{')) continue;
    let object;
    try {
      object = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof object?.effective !== 'boolean' || !Number.isSafeInteger(object.pr) || object.pr < 1) continue;
    const route = filingRoute(object);
    verdicts.push({ pr: object.pr, path: !object.effective && object.reason === 'paths' ? changedPath(object.why) : null, ...(route ? { route } : {}) });
  }
  return verdicts;
}

