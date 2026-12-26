// Linear's adapter. docs/providers/adding-a-host.md#adding-a-tracker lists the fields, and docs/config.md#tracker says why
// each list holds what it holds.

export default {
  id: 'linear',
  name: 'Linear',
  // The server names a Linear connection is known to show, as lib/hosts/ names them: `any` on every host, then per host.
  servers: {
    any: ['linear', 'linear-server'],
    'claude-code': ['plugin_linear_linear', 'claude_ai_Linear'],
    codex: ['codex_apps_linear'],
    // OpenCode's optional session guards check identified direct calls. No extra server name is verified for Linear.
    opencode: [],
  },
  // A connection offers one of these, not both, and a read of either clears the workspace rule. `get_workspace` is what
  // the connections recorded in test/fixtures/hosts/ offer, answering `{ id, name, url }`. A connection that names its
  // tools in PascalCase offers no tool of that name in any spelling: its 151 tools report the workspace only through
  // `GetCurrentUser`, which answers `{ user: { organization: { url } } }`, and only when the call selects `organization`.
  // Its own default fields name no workspace, so a bare call reports none and clears nothing (#1276).
  readTools: ['get_workspace', 'GetCurrentUser'],
  // `prepare_*` counts: those tools are the step before file bytes reach the workspace. `mark_notification` stays out,
  // since it changes only one person's inbox. A connection that names its tools in PascalCase spells the same verbs
  // `CreateIssue`; a Codex app connector lowercases those names and runs their words together, as `createissue`. A
  // pattern matches as it is written (lib/tracker-guard.mjs namesCall), so every verb is listed in both spellings, and
  // the one with no underscore covers the snake_case tool too. `merge_*` is the one that keeps its underscore and gets
  // no PascalCase twin: `MergeIssueLabels` merges labels, and `MergePullRequest` is a code merge, refused to every
  // session by `mergeVerbs` below whatever the workspace rule says. `resolve_diff_thread` is a whole name, which matches
  // every spelling already. `UpdatePullRequest` is a write under `Update*`; the ready rule judges its `statusAction`
  // first, whatever `enabled` says. A write under a verb no pattern here names leaves an unlisted-tool lesson, which is
  // how a verb these lists have not caught up with is found.
  // The last two rows' verbs come from a live connection's own input schemas (#1276): `Edit` edits a comment or an
  // automation; `Bulk` fans one change across issues or teams; `Add` and `Remove` move a team's members; `Pin` pins or
  // unpins; `Set` sets a reminder; `Upsert` creates or updates a draft; `Stop` stops a coding session and `Prompt`
  // steers one; `Rerun`, `Retry`, and `Run` start a review, a check, or an automation. `Resolve*` is the PascalCase
  // twin of `resolve_diff_thread`, which stays as the whole name a snake_case connection sends.
  writeVerbs: [
    'save*', 'create*', 'delete*', 'post*', 'update*', 'share*', 'unshare*', 'submit*', 'retire*', 'restore*', 'prepare*', 'merge_*', 'resolve_diff_thread',
    'Save*', 'Create*', 'Delete*', 'Post*', 'Update*', 'Share*', 'Unshare*', 'Submit*', 'Retire*', 'Restore*', 'Prepare*',
    'add*', 'bulk*', 'edit*', 'pin*', 'prompt*', 'remove*', 'rerun*', 'resolve*', 'retry*', 'run*', 'set*', 'stop*', 'upsert*',
    'Add*', 'Bulk*', 'Edit*', 'Pin*', 'Prompt*', 'Remove*', 'Rerun*', 'Resolve*', 'Retry*', 'Run*', 'Set*', 'Stop*', 'Upsert*',
    // The three label merges, whole names so that no pattern sweeps a code merge in with them. Each deletes the source
    // label and moves every issue, project or initiative carrying it to the target, so each is a bulk write that the
    // workspace, team, and project rules must judge. `merge_*` above already covers them on a connection that spells
    // them with underscores; these reach the other two spellings, where no rule judged them at all.
    'MergeIssueLabels', 'MergeProjectLabels', 'MergeInitiativeLabels',
  ],
  // Where each of those reads holds the workspace: `GetCurrentUser` under the current user's organization, `get_workspace`
  // in its own `url`. A path reaches only where it points, so neither read can be cleared by the other's field. The most
  // specific path comes first, since the first that holds text wins and a broad one before it would shadow the rest.
  workspaceField: ['user.organization.url', 'url'],
  // Relations such as `blocks`, `parentId`, and `duplicateOf` may cross teams, so they stay out of `keyFields`.
  // A PascalCase connection passes these as objects, `team: { key }` or `{ id }`, `project: { id }`, and
  // `issue: { id }`; the guard judges every value such an object names, its `key` and its `id` both, since it cannot
  // tell which one the connector acts on (lib/tracker-guard.mjs namedValues).
  team: { createFields: ['team', 'addTeams', 'setTeams', 'leadTeam'], keyFields: ['id', 'issueId', 'issue'] },
  project: { field: 'project' },
  // A UUID names no team, so the team check skips it: a write by UUID to another team passes.
  idHint: "pass the item's UUID when it is not an issue",
  // Every write tool of its connection is a named tool that reaches the hooks, so no route escapes the guard by being
  // unnamed. One rule, though, cannot fire on the shape a connection passes: `project.field` takes an object whose `id`
  // is a UUID and holds no other path, and a UUID names no project, so `tracker.project.values`, which holds names, is
  // compared against nothing that can arrive. A project that sets that list believes it has project confinement and has
  // none, which `aidrian check` says here so the belief is corrected where the key is written (lib/tracker-check.mjs
  // trackerWarnings), rather than in prose alone. It is the field's shape and not the tool names: the same adapter
  // serves a connection whose project field takes a name, where the rule does its work, and one that later accepts a
  // name or a slug there makes it live again with no change here. The team rule is untouched, since `{ key }` is in
  // that schema on every connection.
  // `needs` keeps it to the projects it is about: one that set no `project` rule asked for no project confinement, and
  // hearing of a field it never configured would be noise in a check that is otherwise silent when nothing is wrong.
  unguardedRoutes: [{
    name: 'the project field of a connection that names a project by UUID alone',
    reason: 'tracker.project.values holds project names, and that field carries no name on such a connection, so every value it can carry is a UUID that names no project and the rule judges nothing: a write reaches any project of the workspace. Where that field takes a name, the rule holds as the key says',
    needs: 'project',
  }],
  // The hosts of the endpoints a Linear MCP server answers on, so a server the team names otherwise in
  // projectRun.mcpServers still maps to this adapter (lib/tracker-guard.mjs trackerOfTool).
  endpoints: ['mcp.linear.app'],
  // What a session of a project run may write (lib/tracker-guard.mjs runWriteRefusal), by tool and input field: an
  // update of one issue, which `save_issue` makes only with `id` (without it, it creates), and a new comment on one.
  // `state` takes a status type as well as a name or id: an issue's session may set only `started`, and the driver's
  // report sets `done`, which the tracker maps to the team's first completed status. `fields` are what an issue's own
  // session may also set; `text` the fields whose text the guard checks, with the comment's body, every string of a
  // patch's operations included but `anchors`, the keys whose text an operation matches existing text by. A `parentId` or `id`
  // on a comment, a reply or an edit, is none of these. `unlabel` takes labels off, as the report on an issue an earlier
  // run labeled for a decision, whose pull request merged since, does. `labelRead` and `statusRead` list a team's labels
  // and statuses, which the driver reads in its first turn.
  run: {
    issue: { tool: 'save_issue', key: 'id', status: 'state', label: 'addLabels', unlabel: 'removeLabels', started: 'started', done: 'completed', fields: ['estimate', 'patch'], text: ['patch'], anchors: ['old_string'] },
    comment: { tool: 'save_comment', key: 'issueId', body: 'body' },
    // The reads whose answers hold issues' text (lib/project-issue-text.mjs issueReadsOf): an issue by its key field,
    // `identifier` or an `id` that is a key, or a list of them under `issues` or `nodes`. `list_issues`, the one tool of
    // `truncatedBy`, cuts a long description at 500 characters and ends it with the marker `truncated` matches whole,
    // "… (truncated, use `get_issue` for full description)"; `get_issue` with no `fields` answers the whole one, so the
    // same words at the end of its description are the issue's own.
    textRead: { tools: ['get_issue', 'list_issues'], keys: ['identifier', 'id'], lists: ['issues', 'nodes'], truncated: /… \(truncated, use `get_issue` for full description\)\s*$/u, truncatedBy: ['list_issues'] },
    labelRead: 'list_issue_labels',
    statusRead: 'list_issue_statuses',
    // The tools a connection that names its tools in PascalCase offers in place of the ones above, each with the one it
    // stands in for. A run cannot be driven through them, and not for want of a name: that connection names an issue by
    // UUID where `key` above is an issue key, takes a status as an object where the run sets a string, moves labels with
    // delta operations where the run has two fields, and offers no list of a team's statuses at all. So a run's session
    // is refused each of them with that gap named (lib/tracker-guard.mjs runWriteRefusal), rather than sent to a tool
    // its connection does not have. Each is a whole name, so one entry covers every spelling a host may send.
    otherNames: [
      { name: 'CreateIssue', instead: 'save_issue' },
      { name: 'UpdateIssue', instead: 'save_issue' },
      { name: 'PostComment', instead: 'save_comment' },
      { name: 'ListIssues', instead: 'list_issues' },
      { name: 'ListIssueLabels', instead: 'list_issue_labels' },
    ],
    // What such a session does instead. `RetrieveEntities` is the one entity read of that connection the run rule lets
    // through, since its own read words are lower-case and these names are not. It is worded to hold wherever a refusal
    // names the run's own tools, not only for the names above: the generic refusal of any other tool adds it beside
    // them (lib/tracker-guard.mjs otherSpelling), so no refusal leaves a session retrying a tool its connection lacks.
    otherHint: 'A connection that spells its tools another way offers none of the run\'s own tools, and a project run cannot write through it: read an entity with RetrieveEntities and put every write in the result',
  },
  // Tools that merge code, refused on a tracker server to every session: a merge goes through `gh pr merge`, which the
  // merge guard judges, and for a session no Human attends only through pr-auto-merge. A name that matches on any other
  // server is refused to a session no Human attends. Some connections name their tools in PascalCase. Those names are
  // listed whole, since `MergeIssueLabels` merges labels, not code.
  mergeVerbs: ['merge_*', 'MergePullRequest', 'EnablePullRequestAutoMerge'],
  // Calls that mark a pull request ready for review, refused as a merge is: `gh pr ready` is the route the ready hold
  // judges. Autopilot can mark a draft ready later, so turning it on or changing its tasks counts as one too, unless
  // `scopes` lists only tasks that never do. With no list, the workspace's own defaults may decide, which the call does
  // not show. A task Linear adds later stays refused until it is listed here.
  readyCalls: [
    { tool: 'update_diff', field: 'statusAction', values: ['markReadyForReview'] },
    { tool: 'UpdatePullRequest', field: 'statusAction', values: ['markReadyForReview'] },
    { tool: 'ManagePullRequestAutopilot', field: 'action', values: ['engage', 'updateScopes'], unless: { field: 'scopes', only: ['checks', 'conflicts', 'agentComments', 'humanComments', 'reviewers'] } },
  ],
  // Tools that only read, under a name the guard's first-word check does not know. Each matches in any case, so
  // `extract_images` covers `ExtractImages` too. A tool here a project run's sessions may call, so a tool that is no
  // verified read belongs in `unnotedVerbs` instead. Each is a whole name, not a pattern: a verb that reads today is no
  // promise about a tool the same verb names later.
  // The `Suggest*` four answer a field's autocomplete options, by `field`, `query`, `limit`, `skip`, and a scope they only
  // read; `AggregateProjects` answers a count, and `CheckTriageResponsibility` who holds a team's triage (#1276).
  // `RetrieveEntities` takes 1 to 10 `{ type, id }` and a field selection, with no mutation argument of any kind, so it
  // reads; it is also the only entity read a run's session can reach on a connection whose names the run rule's own read
  // words, which are lower-case, do not match.
  readVerbs: [
    'extract_images', 'AggregateProjects', 'CheckTriageResponsibility', 'RetrieveEntities',
    'SuggestDocumentProperties', 'SuggestIconProperties', 'SuggestIssueProperties', 'SuggestProjectProperties',
  ],
  // Tools that ask for no unlisted-tool lesson without counting as a read: `authenticate` connects the server, so it
  // writes nothing to the workspace and reads none either. Every rule that enforces one still counts it a write, and a
  // run's sessions are refused it, as they are refused every other read of such a connection until the run block names
  // its tools.
  unnotedVerbs: ['authenticate'],
};
