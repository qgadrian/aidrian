OpenCode dispatches every subagent in the background. For foreground work, wait for the matching
completion notification before dependent work or sign-off. End the turn to receive it when nothing
independent remains. A launch receipt or idle event proves no completion.

Where this install published no session guards, never merge a pull request on OpenCode, even if a local merge skill is
installed: report the reviewed head and leave the merge to the Human. Where it published them, `aidrian pr auto-merge
--check --json` decides, on every path, and a merge happens only on its exit 0. When a required implementation skill is missing, stop and
name it; never skip its gates.
