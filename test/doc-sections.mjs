// The reader every test over a doc's sections shares: a heading of any level, found outside fenced code, and the lines
// it governs. It was written twice over the same page - in test/opencode-capability-guide.test.mjs, to hold each of
// OpenCode's capability declarations to the section that answers for it, and again in
// test/opencode-merge-bodies.test.mjs, to hold § Attended skills to the verdict `computeVerdict` gives - with the same
// heading pattern byte for byte at both sites. The second one is why it lives here.
//
// It is here rather than in either test file because a test file importing another registers that file's cases twice,
// which is the reason test/opencode-delivered-text.mjs exists; this follows it. And it is on the test side rather than
// in plugins/aidrian/lib/, because an install would then carry a reader only these tests use. The plugin's own
// markdown-sections.mjs reads `## ` alone, for a pull request body and a skill's steps; a doc's claims sit under
// headings of four levels, so this reads any of the six and borrows that module's fence detection and anchor key.

import { fencedLines, slug } from '../plugins/aidrian/lib/markdown-sections.mjs';

// An ATX heading of any level: up to three spaces, its hashes, then its title.
const HEADING = /^ {0,3}(#{1,6})\s+(.+?)\s*$/u;

// Every heading of `page` outside its fenced code, as { at, level, title, anchor }. The fences matter: a `#` comment in
// a shell example is no heading, and a page that shows one would otherwise have its sections bounded by it, which the
// guide, with 56 headings and many examples, would hit at once.
export function headings(page) {
  const fenced = fencedLines(page);
  return String(page).split(/\r?\n/u).map((line, at) => {
    const found = fenced[at] ? null : HEADING.exec(line);
    return found === null ? null : { at, level: found[1].length, title: found[2], anchor: slug(found[2]) };
  }).filter((heading) => heading !== null);
}

// The lines of the first section whose heading `wanted` accepts: its own heading line, every deeper heading under it,
// and its fenced code included, since a configuration example is where a guide shows an option's name. Null when no
// heading matches, so a renamed or removed section fails its case rather than passing it on an empty section.
function section(page, wanted) {
  const all = headings(page);
  const start = all.find(wanted);
  if (start === undefined) return null;
  const next = all.find((heading) => heading.at > start.at && heading.level <= start.level);
  return String(page).split(/\r?\n/u).slice(start.at, next === undefined ? undefined : next.at);
}

// By the anchor a link names, and by the heading's own text. Each gives the section's lines, or null.
export const anchorSection = (page, anchor) => section(page, (heading) => heading.anchor === anchor);
export const titleSection = (page, title) => section(page, (heading) => heading.title === title);
