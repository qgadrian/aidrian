// PostToolUse hook for Edit and Write: reports the Markdown lines the write made longer than config.json
// `docs.wrapLimit`. It reads the whole file, so fences and frontmatter are right, and reports only the lines the write
// touched. The write already happened, so exit 2 is feedback: the agent fixes the lines with a follow-up edit.
// Silent outside a project folder, for other files, and when the limit is 0.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { loadConfig } from '../lib/config.mjs';
import { deny, isMain, runHook } from '../lib/hook-io.mjs';
import { fileEditOf } from '../lib/hosts/index.mjs';
import { affectedLines, findWrapViolations } from '../lib/markdown-wrap.mjs';
import { findProject } from '../lib/project.mjs';

const MARKDOWN = /\.(md|markdown|mdx)$/i;
const MAX_REPORTED = 10;

// The hook's body, for the payload `input` (lib/hook-io.mjs callHook).
import { withAttemptWarning } from '../lib/hook-attempt-warning.mjs';
async function body(input) {
  const edit = fileEditOf(input);
  const file = edit?.file;
  const introduced = edit?.shape === 'write' ? edit.content : edit?.shape === 'edit' ? edit.newText : undefined;
  if (typeof file !== 'string' || !MARKDOWN.test(file) || typeof introduced !== 'string' || introduced === '') return;
  const absolute = path.resolve(typeof input.cwd === 'string' ? input.cwd : process.cwd(), file);
  const project = findProject(path.dirname(absolute));
  const limit = project ? loadConfig(project).config.docs.wrapLimit : 0;
  if (limit === 0) return;
  const text = readFileSync(absolute, 'utf8');
  const touched = edit.shape === 'write' ? null : affectedLines(text, introduced, edit.replaceAll);
  // An edit whose text is gone from the file cannot be mapped to lines; say nothing rather than name the wrong ones.
  if (edit.shape === 'edit' && touched === null) return;
  const violations = findWrapViolations(text, limit).filter((hit) => touched === null || touched.has(hit.line));
  if (!violations.length) return;
  const lines = [`The write to ${file} succeeded; do not repeat it. ${violations.length} line(s) you wrote exceed ${limit} characters:`];
  for (const hit of violations.slice(0, MAX_REPORTED)) lines.push(`  ${file}:${hit.line}: ${hit.length} characters`);
  if (violations.length > MAX_REPORTED) lines.push(`  ... and ${violations.length - MAX_REPORTED} more`);
  lines.push('Fix those lines with a follow-up edit: break at sentence boundaries, one sentence per line, never inside a backtick span or a link.');
  deny(lines.join('\n'));
}

export const handle = withAttemptWarning('PostToolUse', body);
if (isMain(import.meta.url)) await runHook(handle);
