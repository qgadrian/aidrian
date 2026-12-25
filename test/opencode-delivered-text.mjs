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
