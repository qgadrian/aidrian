// Typed compaction instructions take precedence over the shared checklist.
import { isMain, print, runHook } from '../lib/hook-io.mjs';
import { summaryContext } from '../lib/summary-context.mjs';

export async function handle(input) {
  const text = summaryContext(input.custom_instructions);
  if (text) print(text);
}

if (isMain(import.meta.url)) await runHook(handle);
