// Decorates only existing hook opportunities; a successful Stop never turns into a send-back.
import { closeSync, existsSync, openSync } from 'node:fs';
import path from 'node:path';

import { attemptOf } from './attempt-clone.mjs';
import { captureHookOutput, exitHook, HookExit } from './hook-io.mjs';
import { attemptWarningDelivery } from './hosts/index.mjs';

const CONTEXT = new Set(['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'SessionStart', 'PreCompact']);
const PLAIN = new Set(['UserPromptSubmit', 'SessionStart', 'PreCompact']);
const BLOCK = new Set(['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'PreCompact', 'Stop']);
export const WARNING = 'Attempt checkpoint: little active time remains before this attempt expires. Preserve unfinished work, review it, and commit and push only through the normal guards when safe. Otherwise leave the files for the next attempt as unreviewed data; do not bypass checks or claim unfinished work complete.';

export function warningOutput(event, text, code, warning = WARNING) {
  if (code === 2 && BLOCK.has(event)) {
    // Exit two still owns stdout: malformed or conflicting structured output cannot be safely embellished.
    if (text.trim()) {
      try {
        const value = JSON.parse(text);
        const specific = value?.hookSpecificOutput;
        if (!value || Array.isArray(value) || typeof value !== 'object'
          || (specific !== undefined && (!specific || Array.isArray(specific) || typeof specific !== 'object'
            || (specific.hookEventName !== undefined && specific.hookEventName !== event)
            || (specific.additionalContext !== undefined && typeof specific.additionalContext !== 'string')))) return null;
      } catch {
        if (/^\s*[{[]/u.test(text)) return null;
      }
    }
    return { stdout: text, stderr: `\n${warning}\n` };
  }
  if (code !== 0 || !CONTEXT.has(event)) return null;
  if (!text.trim()) return { stdout: `${JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: warning } })}\n` };
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    if (!PLAIN.has(event) || /^[\s]*[{[]/u.test(text)) return null;
    return { stdout: `${text.replace(/\n*$/u, '')}\n\n${warning}\n` };
  }
  if (!value || Array.isArray(value) || typeof value !== 'object') return null;
  const specific = value.hookSpecificOutput;
  if (specific !== undefined && (!specific || Array.isArray(specific) || typeof specific !== 'object'
    || (specific.hookEventName !== undefined && specific.hookEventName !== event)
    || (specific.additionalContext !== undefined && typeof specific.additionalContext !== 'string'))) return null;
  const before = specific?.additionalContext;
  const additionalContext = before ? `${before}\n\n${warning}` : warning;
  return { stdout: `${JSON.stringify({ ...value, hookSpecificOutput: { ...specific, hookEventName: event, additionalContext } })}\n` };
}

export function withAttemptWarning(event, body) {
  return async function handle(input, options = {}) {
    const start = options.start ?? 0;
    const cutoff = start + 4000;
    const validStart = Number.isFinite(start) && start >= 0 && start <= performance.now();
    const inTime = () => validStart
      && Number.isFinite(cutoff) && Math.floor(cutoff - performance.now()) > 0;
    let attempt = null;
    const capture = captureHookOutput((text, code) => {
      if (!attempt || !inTime()) return null;
      const composed = warningOutput(event, text, code);
      if (!composed) return null;
      const marker = path.join(attempt.folder, 'checkpoint-warning.sent');
      if (existsSync(marker) || !attempt.current() || !inTime()) return null;
      const fd = openSync(marker, 'wx', 0o600);
      closeSync(fd);
      return composed;
    }, { deferExit: true });
    let result;
    try {
      try {
        result = await body(input, options);
      } catch (error) {
        if (!(error instanceof HookExit) || capture.exitCode === null) throw error;
      }
      const code = capture.exitCode ?? 0;
      const text = capture.output();
      if (text !== null && warningOutput(event, text, code) && inTime()
        && attemptWarningDelivery(input, event, code)
        && !input.agent_id && typeof input.cwd === 'string' && attemptOf(input.cwd)) {
        try {
          const { checkpointAttempt } = await import('./project-checkpoint.mjs');
          if (inTime()) attempt = checkpointAttempt(input, { cutoff });
        } catch {
          // Preparation is advisory. The original handler's output and exit remain authoritative.
        }
      }
      capture.finish(code);
    } finally {
      capture.restore();
    }
    if (capture.exitCode !== null) exitHook(capture.exitCode);
    return result;
  };
}
