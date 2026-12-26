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
  readTool: 'get_workspace',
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
  writeVerbs: [
    'save*', 'create*', 'delete*', 'post*', 'update*', 'share*', 'unshare*', 'submit*', 'retire*', 'restore*', 'prepare*', 'merge_*', 'resolve_diff_thread',
    'Save*', 'Create*', 'Delete*', 'Post*', 'Update*', 'Share*', 'Unshare*', 'Submit*', 'Retire*', 'Restore*', 'Prepare*',
  ],
  workspaceField: 'url',
  // Relations such as `blocks`, `parentId`, and `duplicateOf` may cross teams, so they stay out of `keyFields`.
  // A PascalCase connection passes these as objects, `team: { key }` or `{ id }`, `project: { id }`, and
  // `issue: { id }`; the guard judges every value such an object names, its `key` and its `id` both, since it cannot
  // tell which one the connector acts on (lib/tracker-guard.mjs namedValues).
  team: { createFields: ['team', 'addTeams', 'setTeams', 'leadTeam'], keyFields: ['id', 'issueId', 'issue'] },
  project: { field: 'project' },
  // A UUID names no team, so the team check skips it: a write by UUID to another team passes.
  idHint: "pass the item's UUID when it is not an issue",
  // Every write tool of its connection is a named tool that reaches the hooks.
  unguardedRoutes: [],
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
  // verified read belongs in `unnotedVerbs` instead.
  readVerbs: ['extract_images'],
  // Tools that ask for no unlisted-tool lesson without counting as a read: `authenticate` connects the server, so it
  // writes nothing to the workspace and reads none either, and nothing but its name says `RetrieveEntities` only reads,
  // which no call has confirmed. Every rule that enforces one still counts both a write, and a run's sessions are
  // refused them, as they are refused every other read of such a connection until the run block names its tools.
  unnotedVerbs: ['authenticate', 'RetrieveEntities'],
};
