// A tracker that does not exist, to prove that a new tracker is one adapter file. Never shipped: see test/adapters.test.mjs.
// Its verbs, fields, and server names share nothing with Linear's.

export default {
  id: 'faketracker',
  name: 'Fake Tracker',
  servers: {
    any: ['faketracker'],
    'claude-code': [],
    codex: ['codex_apps_faketracker'],
    opencode: [],
  },
  // One read, reporting the workspace in a field of its own: the other shape a tracker may take, beside several reads
  // and a nested path, is one adapter's choice and needs nothing in shared code.
  readTools: ['site_info'],
  writeVerbs: ['add_*', 'transition_*', 'edit_ticket'],
  workspaceField: 'baseUrl',
  team: { createFields: ['projectKey'], keyFields: ['ticketKey'] },
  project: { field: 'board' },
  unguardedRoutes: [],
};
