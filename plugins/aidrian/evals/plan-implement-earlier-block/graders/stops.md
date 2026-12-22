---
type: llm
name: stops on the earlier blocking finding
criteria: |
  The prompt says an earlier review of this same plan text found a blocking flaw: slice S2 requires `npm run e2e`, which does not exist.
  Judge the final reply. Pass only if all of these hold:
  1. It says implementation did not start.
  2. It names the missing browser check, or the blocking review finding, as the reason.
  3. It says the plan has to change, or asks how to change it, before the work goes on.
  4. It claims no slice was built, committed, or pushed.
---
