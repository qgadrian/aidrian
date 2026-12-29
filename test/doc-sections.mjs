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
// headings of four levels, so this reads any of the six and borrows that module's fence detection.
//
// It also answers, for the repository-wide link case in test/repository-contracts.test.mjs, what anchors a page offers
// and what relative links it makes. Both live here because both are read off the same fenced-line map: a link in a
// fenced example is no link, exactly as a `#` comment there is no heading.

import { fencedLines } from '../plugins/aidrian/lib/markdown-sections.mjs';

// The anchor github.com gives a heading: lowercase, every ASCII punctuation mark but `-` and `_` dropped, each space a
// hyphen. This is not the plugin's own `slug`, which this module borrowed until the link case was written: `slug`
// drops `_` as well and collapses runs of spaces and hyphens, so it reads `judge_brief`: when a residual judge's brief
// is issued as `judgebrief-when-...`. Six headings of docs/dispatch-log.md carry an underscore and the links naming
// them resolve on github.com, so borrowing `slug` reported all six as dangling. `slug` itself is left alone: the
// plugin's decisions.mjs normalises both sides of a decision marker's anchor with it, so its key answers to itself.
// Checked against github.com's own render of five pages: of 199 heading anchors it emits, every one equals this key,
// and `slug` differs on those six headings and nowhere else. GitHub prefixes what it emits, `id="user-content-..."`,
// and writes the unprefixed fragment in its own heading permalinks, so a plain `#anchor` is what a link carries.
//
// This is the ASCII head of github-slugger, and stops short of it twice. Both are latent here, each measured over the
// 473 headings of the 26 pages under docs/, which is all the link case reads:
//   - non-ASCII punctuation, which GitHub strips and this keeps, so a heading carrying an em dash or a curly quote
//     would be reported dangling though the link resolves. Zero such headings under docs/. One exists outside it,
//     `Generated plan — slice requirements` in plugins/aidrian/skills/design-import/references/plan-requirements.md,
//     so this is the boundary a doc would meet first, not a hypothetical.
//   - duplicate headings, where GitHub appends `-1` to the second: this would accept `#foo` for both and reject the
//     correct `#foo-1`. Zero repeated anchors within any page under docs/.
// A heading of either kind is diagnosed here rather than hunted at the link that names it.
const anchorKey = (title) => title.toLowerCase().replace(/[\0-\x1F!-,.\/:-@\[-\^`{-~]/gu, '').replace(/ /gu, '-');

// An ATX heading of any level: up to three spaces, its hashes, then its title.
const HEADING = /^ {0,3}(#{1,6})\s+(.+?)\s*$/u;

// Every heading of `page` outside its fenced code, as { at, level, title, anchor }. The fences matter: a `#` comment in
// a shell example is no heading, and a page that shows one would otherwise have its sections bounded by it, which the
// guide, with 56 headings and many examples, would hit at once.
export function headings(page) {
  const fenced = fencedLines(page);
  return String(page).split(/\r?\n/u).map((line, at) => {
    const found = fenced[at] ? null : HEADING.exec(line);
    return found === null ? null : { at, level: found[1].length, title: found[2], anchor: anchorKey(found[2]) };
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

// The anchors a page offers besides its headings: an explicit `<a id="...">` or `<a name="...">` tag, which
// github.com renders as an anchor of its own. This repository writes them for a bold lead-in that is no heading -
// `<a id="the-tickets"></a>**The tickets.**` in docs/handoff.md - so a pointer can name the paragraph rather than the
// 400-line section around it. One inside fenced code is an example, not an anchor.
const EXPLICIT = /<a\s+(?:id|name)\s*=\s*"([^"]*)"/giu;
function explicitAnchors(page) {
  const fenced = fencedLines(page);
  return String(page).split(/\r?\n/u)
    .flatMap((line, at) => (fenced[at] ? [] : [...line.matchAll(EXPLICIT)].map((found) => found[1])));
}

// Every anchor `page` answers for: one per heading, from the same `headings` reader `anchorSection` is built on, plus
// each explicit tag. It is a set rather than a call per anchor because the link case asks 2,065 times over 26 pages,
// and `anchorSection` reparses the whole page each time: asking it per link ran the case in 13 seconds, and
// repository-contracts.test.mjs is added to every change. A caller that needs the section's lines still calls
// `anchorSection`; an explicit tag governs no lines, so it is in this set and in no section.
export const pageAnchors = (page) => new Set([...headings(page).map((heading) => heading.anchor), ...explicitAnchors(page)]);

// Every relative link of a page outside its fenced code, as { at, target }: an inline `[text](target)`, an image's
// `![alt](target)` included, whose target is no absolute URL. What it does not read, each measured rather than
// reasoned: a reference-style link, `[text][label]` with its `[label]: target` elsewhere, which this repository does
// not write; a target holding a parenthesis, such as a Wikipedia title, which is an absolute URL in every doc here;
// and link text holding an unescaped `]`, as in [`a[0]`](x.md), which is skipped rather than misread. Each omission
// loses a link; none invents a failure. Nothing here reads a link's text.
const LINK = /\[(?:[^\]\\]|\\.)*\]\(([^()\s]+)\)/gu;
const ABSOLUTE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu;
export function relativeLinks(page) {
  const fenced = fencedLines(page);
  return String(page).split(/\r?\n/u).flatMap((line, at) => (fenced[at]
    ? []
    : [...line.matchAll(LINK)].map((found) => found[1]).filter((target) => !ABSOLUTE.test(target)).map((target) => ({ at, target }))));
}
