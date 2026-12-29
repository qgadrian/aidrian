// Typed compaction instructions take precedence over the shared checklist.
import { isMain, print, runHook } from '../lib/hook-io.mjs';
import { summaryContext } from '../lib/summary-context.mjs';

import { withAttemptWarning } from '../lib/hook-attempt-warning.mjs';
async function body(input) {
  const text = summaryContext(input.custom_instructions);
  if (text) print(text);
}

export const handle = withAttemptWarning('PreCompact', body);
if (isMain(import.meta.url)) await runHook(handle);
