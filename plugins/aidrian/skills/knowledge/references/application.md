# Apply knowledge to a change

## Plan and brief

Put guidance and index edits in the implementing owner's scope and commit. Reject a plan that leaves a page
stale until a later slice. Serialize edits to shared pages. Later consolidation is fine only if each commit
stays accurate. If a higher-priority rule requires a different owner, record the authority, paths, owner,
dependency and verification in the plan. Resolve ownership before dispatch. Correct an already committed
omission in the same pull request with a new commit, not a rewrite.

Pick the actual owner by the agent rule. Before dispatch, derive minimum tags from that role, the project
registry and the task, including `product_sensitive` when applicable. Without registry guidance use role
and task tags plus topic search. Keep this minimum independently of the return. Pass tags, surface and
assigned checkout in the brief, along with the same knowledge executable for both checks below.

## Owner, including direct work

Before editing, route in the assigned checkout, read required docs and follow applicable references.
Never inherit reported reads. Route additions as scope expands and report added tags. Resolve again for
a fresh child, replacement brief, checkout or guidance change. Reread changed guidance even at the same path.
Block affected work on a malformed configured index, inaccessible required reference or unresolved conflict.
Without project setup use the skill's project-file fallback and report coverage unavailable, not passed.

For each materially different pattern, identify the governing rule and a comparable implementation before
choosing a design. Treat independent reads and writes separately. Return these fields to review even without
a child dispatch, alongside the usual handoff, without copying doc bodies or changing `compliance`:

- `loaded_docs`: one literal path per string, including extra topic reads. Keep optional unread links in `deferred_refs`.
- `knowledge_application`: a list of `{surface, rule, example, choice}`. Cite the authoritative section and
  comparable symbol. Explain the choice, including departures. Where no precedent exists give the bounded
  search and rationale, not an invented convention.
- `docs_impact`: `{paths, reason}` naming affected guidance and indexes. Explain even an empty list.

## Compare twice

1. Owner: before editing compare the declared reads so far against the expected tags including additions.
2. Dispatcher: before review match the current brief, owner and worktree to the dispatch record and current
   return. A reused filename proves nothing. Send missing or stale returns back. Compare the returned list
   against the original minimum plus reviewed additions, never just tags the owner reports.

In that checkout run `aidrian-knowledge coverage backend code_style < handoff.json` with the actual tags.
For an inline list pipe only `{"loaded_docs":[...]}`. Use the same executable for `route` and both comparisons:
plugin defaults have absolute paths that differ between installations and branches. Take only the path
column, without source labels. Tags, grouped paths, commands, summaries and deferred links do not count.
Without the CLI ask a dispatcher with routing access for only the path column for the same assignment
(checkout, tags and executable), including absolute local source paths and enabled defaults, never private settings.
Use allowed tools only to read guidance and compare declarations manually. Label the check manual.
If the full source list or applicable guidance cannot be established, coverage is unknown, never complete.
Block affected work when required guidance is inaccessible.
For missing coverage request one targeted correction (read omissions, revisit choices and recheck), then
block that slice if still missing. A declaration is not evidence of access, understanding or compliance.

## Independent review

Before commit check the rules, examples and choices against the actual diff including untracked files and
tests for each behavior. Compare affected guidance and index paths **and content** with the change, including
claimed no-doc cases. Return a supported finding through the existing disposition process or briefly explain
conformity. A convention finding needs a cited project rule or measured ratio. One neighbor illustrates a
choice, not a rule; written guidance wins over legacy examples.

At integration verify assembled behavior, discovery of new pages through the index and project freshness
commands. Neither lint nor `docs_current` alone establishes accuracy.
