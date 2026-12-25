// Readers for the text OpenCode is delivered in place of a shared skill's steps, shared by every test over a replaced
// body. They were written in test/opencode-merge-bodies.test.mjs and moved here when `lesson-triage` gained a body of
// its own: a second file importing the first would have registered the first file's cases twice. The cases that
// exercise these readers stay in the merge test, where they were written and where their counter-examples live.

// Every fenced block of a Markdown body, with the lines inside it.
// R8-24: a fence may be written with tildes as well as backticks, and Markdown treats them alike. Recognising only
// backticks meant a tilde-fenced block could hold an extra command while the compared list stayed unchanged, so the
// exact comparison would have seen nothing. A fence closes on the same character it opened with, as Markdown requires,
// so an inner fence of the other character is content rather than a terminator.
export function blocks(text) {
  const found = [];
  let open = null;
  let marker = null;
  // The opener's length lives here, not on `open`: an own property on the array would show up in a deep comparison of
  // the extracted lines, which is how the first version of this fix failed its own case.
  let markerLength = 0;
  for (const line of text.split('\n')) {
    const fence = /^\s*(`{3,}|~{3,})(.*)$/u.exec(line);
    // R9-28: a closing fence is valid only when it uses the opening character, is at least as long, and carries
    // nothing after it. Closing on any line with the opening character dropped a run that Markdown keeps inside the
    // block - a four-marker opener, a three-marker line, an extra command, a four-marker closer - so the extra command
    // left the compared list while still being inside the fence for a reader.
    const closes = open !== null && fence
      && fence[1][0] === marker && fence[1].length >= markerLength && fence[2].trim() === '';
    if (fence && (open === null || closes)) {
      if (open) {
        found.push(open);
        open = null;
        marker = null;
      } else {
        open = [];
        markerLength = fence[1].length;
        marker = fence[1][0];
      }
      continue;
    }
    if (open) open.push(line);
  }
  if (open) found.push(open);
  return found;
}

// A code span that names a command, as opposed to one naming a field or a label.
export const NAMES_COMMAND = /^(?:aidrian|gh|git)\s+[a-z]/u;

// One class, and it must hold every character that changes what a shell does with the line - separators and
// redirections included. An earlier version omitted `&`, `>` and `<` on their own, so a named command that chained or
// redirected would have passed the case that exists to stop exactly that, and `&` is the character that caused the
// first high. It is the same set the exact-command checks use, so none can drift wider than another.
export const UNSAFE_IN_A_COMMAND = /<[^>]*>|\[[^\]]*\]|[<>&$`|;(){}*?!~\\'"]/u;

// R8-23's second half: a single-backtick extractor splits a valid double-backtick span around the backtick inside it,
// so it tested only the harmless prefix and the substitution went unexamined. A double-backtick span is matched first,
// whole, and only then the single form.
export const codeSpans = (text) => [...text.matchAll(/``(.+?)``|`([^`\n]+)`/gu)].map((match) => match[1] ?? match[2]);

// The words a delivered body forbids the run from applying to its own work, because nothing it reads establishes any of
// them. A replaced description is the one line a person reads before choosing the skill, and nothing downstream
// observes it - the catalog proof returns no description for an attended skill - so a promise made there is never
// contradicted by anything a session sees. `autopilot`'s first description promised a *reviewed* draft while its body
// forbade the run from calling a head reviewed; a run whose bot review timed out, ran out of quota or found no reviewer
// still reaches that draft. The per-skill digest catches movement, not truth, and each skill's own `doesNotMatch`
// covers only its own shared name's promise, so the closure lives here instead: every replaced description, checked
// against one list.
export const VERDICT_WORDS = ['reviewed', 'approved', 'signed off', 'sign-off', 'green', 'eligible', 'merged', 'ready'];

// What a replaced description may not claim: a verdict word above, or a capability the skill's own notice denies. The
// notice is the authority, since it states this host's position for that skill; the description must not sell past it.
// Returns the problems found, so a caller can name each rather than asserting a bare boolean.
export function descriptionProblems(description, notice) {
  const problems = [];
  const text = String(description);
  // Naming a word is not claiming it: every shipping description has to be able to say what the skill does *not* do,
  // and `pr-merge-when-green`'s says "cannot merge" for good reason. So a word inside a denial in its own clause is not
  // read as a claim - a clause ending at `.` or `;`, since that is what separates "it neither merges nor marks ready"
  // from a later sentence that would claim one. The first version omitted this and rejected the very description it was
  // written to correct, which is how an absence-shaped check starts passing on prose that says neither thing.
  const claims = (pattern) => pattern.test(text)
    && !new RegExp(`(?:neither|nor|never|not|no|cannot|does not|without)[^.;]*${pattern.source}`, 'iu').test(text);
  for (const word of VERDICT_WORDS) {
    if (claims(new RegExp(`\\b${word.replace('-', '[- ]')}\\b`, 'iu'))) problems.push(`claims the verdict word "${word}"`);
  }
  // A claim of an act the skill's own notice denies. The notice is the authority: it states this host's position for
  // that skill, so a description may not sell past it.
  const denied = /[Nn]ever (?:run )?`?gh pr (?:merge|ready)|refuses|grants no authority|stops at the draft|no phase of it proceeds/u
    .test(String(notice));
  for (const [act, pattern] of [['merge', /\bmerges?\b/iu], ['mark ready', /\bmarks? (?:it )?ready\b/iu],
    ['run unattended', /\bunattended\b/iu]]) {
    if (denied && claims(pattern)) problems.push(`claims it can ${act} while its notice denies it`);
  }
  return problems;
}
