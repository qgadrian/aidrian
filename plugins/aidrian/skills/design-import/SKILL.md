---
name: design-import
description: Turn a Claude Design export (folder or zip) into a committed design import and plan.
---

# design-import

Import a Claude Design (`claude.ai/design`) bundle and commit its visual sources and implementation plan together.

This is the project's design-to-code entry point. It never writes production code,
never opens a PR, never closes anything, and never bypasses git hooks. It
does not load the project's `design_bundle` knowledge into its own context —
the specialists it dispatches load it through the `knowledge` skill.

`design-source-explorer`, `planning-agent`, `designer`, `frontend-developer`, `architect`, and `product-manager` are this plugin's agents:
spawn them as `aidrian:<name>` in Claude Code and `aidrian-<name>` in Codex and OpenCode.

Implementation runs separately, on the same branch: after the plan exists, the user reviews it
with the `plan-review` skill and runs the `plan-implement` skill from the import's worktree,
which executes the plan slice-by-slice through `designer` and `frontend-developer`.

## Design-source specs (per-tool)

Generic implementation rules are tool-agnostic and live in the project's
`design_bundle` knowledge, next to one recognition spec per design tool:

- Claude Design → the project's Claude Design bundle spec. It is invariant- and role-based because the
  export format drifts; its self-healing rule routes a spec update to `doc-updater`.
  Without a spec, `design-source-explorer` classifies from first principles and records the gap.
- Another tool → a sibling spec under the same tag; this skill does not change.

## Argument grammar

In Claude Code the skill runs as `/aidrian:design-import`; on any host it takes:

```
<bundle-path> [--slug <slug>] [--variant <id>]
```

- **`<bundle-path>`** (required) — a local folder or a local zip of a Claude
  Design handoff bundle. If missing, ask once and proceed.
- **`--slug <slug>`** (optional) — the design-import slug; defaults to a name
  derived from the bundle directory or zip filename (lowercased, non-`[a-z0-9]`
  runs collapsed to `-`, leading/trailing `-` stripped). The import is
  committed to `docs/design-imports/<slug>/`.
- **`--variant <id>`** (optional) — resumes after an unresolvable-source
  `needs_input` stop. The `<id>` is one of the page / generation / variant
  identifiers the prior run listed.

## Stop semantics

- **stop** — abort and surface a structured report.
- **stop and ask** — surface a specific question that needs a user answer.

## Workflow

Before creating a worktree, dispatching any agent or writing import files, check the active host's
available agents for both `design-source-explorer` and `planning-agent` under their host names.
If either is unavailable or unverified, name every missing role and **stop**.

1. **Accept arguments, then the workspace.** Resolve `<bundle-path>` to an absolute path, `<slug>`, and `<variant>`.
   Confirm the bundle path exists on disk. If it does not → **stop and ask**.
   In the main checkout, create a task worktree on `feat/design-<slug>` with the `worktree-new` skill
   (`aidrian worktree new feat/design-<slug>`); in a task worktree already, use it. A re-import reuses the branch.
   Give every dispatch the worktree's absolute path; the commit lands there, and the plan's `workspace_decision` records it.

2. **Dispatch `design-source-explorer`** with the bundle
   path, the slug, and the chosen variant when one was supplied. The explorer
   recognizes the bundle by markers, resolves the canonical design source
   (page / surfaces), classifies every file per
   the project's bundle spec, and — when unblocked —
   writes the design import to `docs/design-imports/<slug>/` (`DESIGN.md`,
   `inventory.md`, curated `source/`).

3. **Handle the explorer result.** `design-source-explorer` can return two
   classes of outcome — a hard `needs_input` stop, or a recorded flag that the
   pipeline continues past.
   Read `references/explorer-outcomes.md` and act on the outcome it describes:
   an unresolvable canonical source or a malformed bundle **stops**; token divergence **proceeds** with a flag.

4. **Re-invocation with `--variant`.** When re-invoked with `--variant` after
   an unresolvable-source stop, the explorer proceeds with the chosen
   page/variant and writes the design import.

5. **Dispatch `planning-agent`** to author the generated
   plan per the slice requirements in `references/plan-requirements.md`; put them in the dispatch, with the workspace.
   The plan is written to `docs/design-imports/<slug>/plan.md`.

6. **Mechanical contract check.** When the project has a design-import lint,
   `design-source-explorer`'s handoff names its command (from the
   `design_bundle` knowledge); run it after the plan is written. A failure means `design-source-explorer` or
   `planning-agent` produced a structurally non-conformant artifact — route
   the fix back to that specialist before reporting success; never hand the
   user a plan that fails the committed contract.

7. **Commit the design import.** Commit `docs/design-imports/<slug>/`, including
   any `source/` files the explorer deleted on a re-import (and the
   superseded banner in an older import's `DESIGN.md`, when the explorer added
   one) as one commit in the worktree, through the project's normal git hooks. The dispatched
   agents only write files; this is the one commit the skill makes, and nothing is pushed:
   `plan-implement` pushes the branch with its first slice. Under the `orchestrator`, which writes no git, `doc-updater` makes it.

8. **Recommend a plan review, then stop.** Surface the final report, shaped as `references/final-report.md` says, with the
   worktree path; tell the user to review `docs/design-imports/<slug>/plan.md` there before implementation.
   Implementation is a separate run; this skill does not implement.

## Hard rules

- **No production code, no PRs.** The skill never edits application source. Its only commit is the design import
  under `docs/design-imports/<slug>/`, in workflow step 7, with the project's git hooks running: never `--no-verify` or another bypass.
- **No bloat in skill context.** The skill does not Read the project's
  `design_bundle` knowledge into its own context. Specialists load it through the `knowledge` skill.
- **Project knowledge is authoritative.** See the `knowledge` skill § Precedence.
- **The bundle is a visual source only.** It is never a logic or product
  source. Data-wiring and behavior stay gated on `product-manager` +
  `architect`.
- **Never guess past a blocking stop.** Unresolvable-source and
  malformed-bundle stops are relayed verbatim; the user resolves them. Token
  divergence is not a stop — it is flagged into a gated `S0` plan slice and
  the pipeline proceeds (see workflow step 3 and `references/explorer-outcomes.md`).
- **Stateless sub-agents.** Every dispatch includes the context that agent
  needs; never paste this skill or the parent conversation verbatim.
- **Concise final report.** No restating the bundle contents.

## Cross-references

- The project's `design_bundle` knowledge: the bundle spec and the fidelity contract slices inherit.
- The `planning-agent` skill: the Plan-File Schema, in its `references/plan-file.md` and `references/design-import-plan.md`.
