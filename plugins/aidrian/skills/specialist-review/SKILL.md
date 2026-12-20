---
name: specialist-review
description: One agent's focused review of the current branch's changes, kept warm for follow-up. Not a pull request review.
---

# specialist-review

Run one agent's review of the current branch: its commits since the base, plus tracked changes not yet committed.
The agent stays available afterwards, so the user can discuss its findings with it.
For a review of a pull request by several agents, use the `pr-review` skill.

Before you start, follow the `knowledge` skill. Spawn the project's agent of that name when the host lists one;
otherwise use the plugin agent listed under the name described in the `knowledge` skill.
The agent loads its own knowledge; this skill reads only the project's `issue_tracker` knowledge, to find the linked issue.

## Arguments

```text
<agent> [--base <ref>] [--full] [--fresh] [--stop] [--stop-all]
```

| Argument | Effect |
| --- | --- |
| `<agent>` | The reviewer, by agent name. Short forms: `arch`, `backend`, `design`, `pm`, `ux`, `security`. |
| `--base <ref>` | Compare against this ref instead of `origin/<defaultBranch>`. |
| `--full` | Send the whole diff, even past 50 files or 2,000 lines. |
| `--fresh` | Forget the kept agent for this branch and agent, and spawn a new one. |
| `--stop` | Forget the kept agent for this branch and agent. Spawn nothing. |
| `--stop-all` | Forget every kept agent for this branch. Spawn nothing; `<agent>` is optional. |

`references/lenses.md` has a lens for `architect`, `backend-developer`, `designer`, `product-manager`, `ux-specialist`,
and `security-engineer`. Any other agent, such as a project's own reviewer, gets the generic lens there.
When neither the project nor this plugin has an agent of that name, stop and list the names the host shows.

## State

`<state>/reviews/specialist-agents.json`, where `<state>` is the folder `aidrian state` prints, keeps one entry per warm agent,
keyed `<branch>:<agent>`:

```json
{
  "feat/search:architect": {
    "agent_id": "a1b2c3d4", "agent": "architect", "branch": "feat/search",
    "base_sha": "<merge base>", "head_sha": "<head at the last review>",
    "created_at": "<ISO 8601>", "last_used_at": "<ISO 8601>"
  }
}
```

- A missing or unreadable file counts as empty. Write the whole file to a temporary file, then rename it over the old one.
- Reuse an entry only when this parent session's own dispatch history confirms the same reviewer,
  branch, base and child id. A saved file or a reviewer's prose alone cannot establish that link.
  If the history is missing or ambiguous, discard the entry and start a fresh review.

## Procedure

### 1. Scope

Read `references/scope-resolver.md` and follow it.
On `blocked`, render the blocked block from `references/render.md` and stop.
On `nothing_to_review`, render the empty block and stop without a spawn.

### 2. State and flags

Read the state file, then take the first line that applies:

- `--stop`: delete `<branch>:<agent>`, write the file, render the stopped block, and stop.
- `--stop-all`: delete every entry that starts with `<branch>:`, write the file, render the stopped block with each key, and stop.
- `--fresh`: delete `<branch>:<agent>` and go to 3a.
- A verified entry with the same `base_sha`, a different `head_sha` and `diff_lines` under 2,000: go to 3b.
- Anything else goes to 3a: no entry, the same head (the user asked for a new look),
  or a diff too large to send again to an agent that already holds the last one.

### 3a. Cold spawn

Read `references/lenses.md` and build the cold brief with the agent's lens and brief shape. Spawn the agent with it.
For dispatch and resume details, see [Following up with a dispatched agent](../knowledge/references/handoff.md#following-up-with-a-dispatched-agent).

Wait for the dispatched reviewer to finish. A running notification is only a receipt.
When the host supplies a reusable child id, store it as `agent_id` with `created_at` and
`last_used_at` set to now. Otherwise clear any old entry, note `agent id not captured`
and keep the review. The next run starts fresh.

### 3b. Warm refresh

Resume the verified reviewer with the refresh message from `references/lenses.md`.
Wait for completion from that same child before accepting a reply.
When the host says no agent has that id, delete the entry, note `warm reuse failed`, and go to 3a.
When a hook refuses the send because the agent sat idle with a large context, do the same: a fresh agent costs less.
On a reply, set the entry's `head_sha` and `last_used_at`.

### 4. Render

Compute each finding's verdict from the agent's own axes:

```bash
aidrian pr disposition --severity <s> --likelihood <l> --affects <a> [--cost <c>] [--cites <doc>#<section>]
```

Pass the agent's `cites` as `--cites` only when it names a written project rule that the code breaks.

A finding without `likelihood` or `affects` gets `needs_axis`; never fill in an axis for the agent.
Then render with `references/render.md`: the findings in the order to fix them, and the agent's status as it returned it.

## Invariants

- Read-only on git: no stage, commit, push, or branch switch. No verification commands, and no other agents.
- Relay the agent's status, axes, and words as it returned them. `needs_input` and `blocked` are not a finished review.
- Print the agent id whenever there is one: follow-up questions reach the agent through it.
- Send a follow-up directly to the verified reviewer. If unavailable, explain that a fresh review is needed.
