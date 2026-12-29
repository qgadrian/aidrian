// PreToolUse hook for Edit, Write, NotebookEdit, and Codex's apply_patch: the main-checkout rule for file writes, then
// the review-disposition rule on a review manifest's text after the write (lib/finding-disposition.mjs
// manifestWriteProblem), then the terms rule (lib/terms.mjs) on the lines the write adds. lib/rules/main-checkout.mjs
// decides the first; anything this hook cannot read lets the write run. A block is recorded as the Bash hook records its blocks (lib/hook-deny.mjs).
// A terms hit of severity `warn` lets the write run and tells the agent, through the hook's additional context.

import path from 'node:path';

import { loadConfig } from '../lib/config.mjs';
import { anchorClones } from '../lib/attempt-clone.mjs';
import { block, isMain, print, runHook } from '../lib/hook-io.mjs';
import { isIgnored } from '../lib/git.mjs';
import { fileEditOf } from '../lib/hosts/index.mjs';
import { findProject } from '../lib/project.mjs';
import { checkTool } from '../lib/rules/main-checkout.mjs';

const MAX_REPORTED = 10;

// The hook's body, for the payload `input` (lib/hook-io.mjs callHook).
import { withAttemptWarning } from '../lib/hook-attempt-warning.mjs';
async function body(input) {
  // An attempt clone is linked only for the session the payload names (lib/attempt-clone.mjs).
  anchorClones({ session: input.session_id });
  const reason = checkTool(input);
  if (reason) await block(input, 'main-checkout', reason);
  const drift = await manifestDrift(input);
  if (drift) await block(input, 'review-disposition', drift);
  const hits = await termHits(input);
  if (!hits.length) return;
  const { formatHit } = await import('../lib/terms.mjs');
  const shown = (list) => [...list.slice(0, MAX_REPORTED).map(({ file, hit }) => `  ${formatHit(file, hit)}`), ...(list.length > MAX_REPORTED ? [`  ... and ${list.length - MAX_REPORTED} more`] : [])];
  const blocking = hits.filter(({ hit }) => hit.severity === 'block');
  if (blocking.length) {
    await block(input, 'terms', [
      `Blocked: this write adds ${blocking.length} banned term(s) from the project's terms file:`,
      ...shown(blocking),
      'Write it again with the replacement each line names. A term that is right here belongs in the rule\'s "exclude", which the project decides.',
    ].join('\n'));
  }
  const context = [`The write adds ${hits.length} term(s) the project's terms file warns about; use the replacements in a follow-up edit:`, ...shown(hits)].join('\n');
  print(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: context } }));
}

export const handle = withAttemptWarning('PreToolUse', body);
if (isMain(import.meta.url)) await runHook(handle);

// The review-disposition refusal for this write, or null. Only a write with a review manifest among its targets, in any
// host's file tool (lib/hosts/index.mjs fileEditOf), reads further. Each target is resolved against the call's folder
// first: a call from inside a `reviews` folder may name the manifest by its name alone.
async function manifestDrift(input) {
  const targets = fileEditOf(input)?.targets ?? [];
  const cwd = typeof input.cwd === 'string' ? input.cwd : process.cwd();
  const { isManifestPath, manifestWriteProblem } = await import('../lib/finding-disposition.mjs');
  if (!targets.some((target) => typeof target === 'string' && isManifestPath(path.resolve(cwd, target)))) return null;
  const { addedLines } = await import('../lib/terms.mjs');
  try {
    return manifestWriteProblem(addedLines(input, cwd).map(({ file, text, before }) => ({ file: path.resolve(cwd, file), text, before })));
  } catch {
    return null;
  }
}

// Every terms hit in the lines the write adds, as { file, hit }, with `file` relative to its project. Each file is
// judged by its own project, so a patch from a parent folder, or across projects, uses each file's rules. Silent outside
// a project and while its config.json `terms.file` is null.
async function termHits(input) {
  const cwd = typeof input.cwd === 'string' ? input.cwd : process.cwd();
  const terms = await import('../lib/terms.mjs');
  const rulesOf = new Map();
  const hits = [];
  for (const { file, lines, text, before, reliable } of terms.addedLines(input, cwd)) {
    const absolute = path.resolve(cwd, file);
    const project = findProject(path.dirname(absolute));
    if (!project) continue;
    if (!rulesOf.has(project.root)) {
      const config = loadConfig(project).config;
      rulesOf.set(project.root, config.terms.file === null ? [] : terms.loadTerms(project, config).rules);
    }
    const rel = path.relative(project.root, absolute);
    const rules = rulesOf.get(project.root);
    // A rule that reads every file skips what git ignores, as lint does; git is asked only when such a rule applies.
    const ignored = rules.some((rule) => rule.everywhere) && isIgnored(project.root, rel) === true;
    for (const hit of terms.scanLines(lines, rel, rules, { text, before, reliable, ignored })) hits.push({ file: rel, hit });
  }
  return hits;
}
