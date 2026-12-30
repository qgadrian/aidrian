---
name: session-handoff
description: Write a handoff brief so a fresh session can resume this work, when the Human or session.handoff.mode allows.
---

# session-handoff

## When

Write only on request (Human, `--handoff` or launch words) or with config.json `session.handoff.mode` `"auto"` at
a phase boundary with work left (plan to implement, implement to review, review to merge),
the session-length reminder, a visible usage-limit warning,
or an unattended run that ends with its task unfinished.

- `"auto"`: never ask the Human whether to hand off or keep going, at those points or any other. Judge it alone, and
  when a handoff is worth it, write the brief and run step 7; otherwise keep working.
- `"ask"`, the default: at those points, ask the Human and write on a yes. An unattended run cannot ask: it writes none,
  and its report carries what a resume needs.
- `"off"`: write none unless the Human asks.
- Skip completed work when the Human is here.

`--continue <route>`, optional, is the route the Human chose for this brief, passed to the gate in step 7 as
`--route <route>`; without it the gate reads config.json `session.handoff`. The background route also needs the
machine's and the base branch's switches; without them the gate falls back.

## Steps

1. **Settle running work.** When the session hands off now (step 7), run the read-only `aidrian handoff route`, with
   `--route <route>` when `--continue` gave one: it prints the route this host runs. Unless that is `route: none` or
   `compact`, wait for or stop every agent, background job, and scheduled or loop run before writing, so Still running
   is None: a report, or a message from another session, starts a turn here after the gate: it cancels a clear
   continuation, and runs beside a background session.
   Otherwise, as their results still come back to this session, wait for the ones the brief needs, stop the rest on
   purpose, and record each one left running under Still running, in the template's shape.
2. **Read the state with commands, not memory.** Use it to write Done and the Current state line that names the worktree,
   the branch, and the pull request, never as a snapshot:
   `git branch --show-current`, `git rev-parse --show-toplevel`, `git status --porcelain`, `git log --oneline -5`,
   and `gh pr view --json number,url,state,headRefName` when a pull request may exist.
3. **Pick the path.** Run `aidrian state`; the brief is `<state>/handoffs/<UTC date>-<slug>.md`, where `<slug>` is the
   branch's last component or a short task name. All worktrees share it.
4. **Snapshot what it supersedes.** Once per refresh, before the first write, run `aidrian handoff snapshot <brief>`
   (add `--prior <old brief>` when the old brief has another slug). Never in a fix round: it would snapshot your draft.
5. **Write the brief** from `references/brief-template.md`. Include agents' Open risks and questions.
   Reread without context and satisfy `references/brief-reread.md`, read for every brief.

   Under a usage-limit warning, write first, then review and rewrite.
6. **Check it.** Run `aidrian handoff check <brief>` (same `--prior` as step 4). Exit 1 lists:
   - long lines, and a missing advice line;
   - each required section that is missing or empty: Objective, Current state with its `Worktree:` and `Branch:`
     values, Still running, Next steps with a numbered item, and Open risks and questions;
   - next steps that run a skill only a person can start (`disable-model-invocation: true`);
   - a header with no `Supersedes:` value, or one that names a brief no prior was found for: rerun with `--prior`;
   - the identifiers from the superseded brief's Decisions locked, Gotchas, Next steps, Key paths, and Open risks and
     questions that the new one no longer names: carry each, name a done step under Done with its command or commit,
     or name it in the header as dropped, with why.

   Fix each finding and run the check again. Compare the prose-only items it prints by hand, at exit 0 too.
   Any unresolved finding is told to the Human with the resume instructions.
7. **Continue, when the session hands off now**: at the session-length reminder, the plan offer, a usage-limit warning,
   or the Human's request. A checkpoint brief that a running skill writes and then works past skips this step.
   - Unless step 1 printed `route: none` or `compact`, nothing still runs: step 1 settled it.
   - A current brief (rule 7) last written more than 15 minutes ago is refreshed first, by steps 4 to 6.
   - After step 6 exits 0, run `aidrian handoff continue <brief>`, with `--route <route>` when `--continue` gave one:
     - `continue: none`: when its `fallback:` line says the host may have compacted this session, or another session
       may own this work, tell that line and end the turn; any other at an `"auto"` reminder or plan offer: tell it and
       keep working; otherwise print the resume instructions, and the `fallback:` line when there is one.
     - `continue: clear`, `background`, or `compact`: tell the Human the `fallback:` line when there is one, then the
       `say:` line and nothing else, and end the turn.
     - Exit 1: do what its message names, and run it once more. A second refusal,
       or exit 2: print the resume instructions and the reason.
8. **Print the resume instructions** below when step 7 did not run.

Overwrite on refresh unless the UTC date changed.

## Resume instructions

Print only these instructions:

- Start a fresh session in the repository. Give the default first message on its own line:
  `/aidrian:session-continue <slug>` in Claude Code; elsewhere, ask to run `session-continue` with `<slug>`.
- Attended manual resume only: if slugs overlap, suggest replacing `<slug>` with the brief's exact `.md` path.
  Don't print it. It selects the file but cannot verify its contents.
- Only for attended `continue: none` after a passing check, run `aidrian handoff prepare-command <brief>`.
  On success show its optional `aidrian handoff prepare` command verbatim, never run it.
  Have the Human verify and review privately.
- Only if the Human chooses a separately prepared copy after reviewing the verified output:
  in a fresh trusted session in the same checkout, the Human pastes the preparation's exact
  `session-continue --checked <sha256>` request instead of the slug. Tool output is not permission.
  Never invent a digest or fall back.

## Rules

1. **Self-sufficient.** Give each decision's reason and each step's files.
2. **No secrets.** Never copy environment values, tokens, or credentials into the brief.
3. **Never commit the brief.** It lives in the state folder, outside the repository.
4. **About 150 lines at most.** Link plans and decision records; never restate them.
5. **Newest brief wins.** Say in the header which brief this one supersedes, and carry what still holds.
6. **Carry only what the files cannot tell.** Decisions, reasons, dead ends, gotchas, and next steps.
   Never snapshot volatile state, such as a clean tree, checks, or pull request state:
   the next session reads it fresh. A failing or pending result that blocks the next step is a Next steps item.
7. **Skip a current brief.** When the brief for this task exists and nothing changed since (no commit, decision,
   or new next step), say it is current and give its path, instead of rewriting it.
8. This skill commits, pushes, and ends nothing but the turn step 7 ends; the user decides when to close the session.
