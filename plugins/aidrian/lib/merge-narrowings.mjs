// The two narrowings a `configured` merge delivery (lib/guard-receipt.mjs mergeGuardDelivery) adds to the shared merge
// steps, as ONE text composed by both surfaces that carry them: the configured session start line
// (scripts/hook-session-start.mjs) and the configured skill notice (opencode/install.mjs). `command` is how the surface
// spells the harness command, which is the only part that differs between them.
//
// The start line is the surface that always arrives: an install delivers no skill text for a skill a project supplies
// itself, so a project's own merge skill reaches a session with no notice, and a project cannot replace this plugin's
// session start. The notice repeats the sentences because the merge happens far from the start of the session.
//
// It imports nothing, because the OpenCode installer loads it and the bridge's modules may import only leaves that
// import node: built-ins alone (test/opencode-bridge.test.mjs).
export const configuredMergeNarrowings = (command = 'aidrian') => Object.freeze([
  `\`${command} pr auto-merge --check --json\` permits every path, a merge the Human asked for in this session included, `
  + 'and a merge happens only on its exit 0, with the choices its answer gives.',
  'The pass that permits a merge is the one taken immediately before it, about the commit being merged: re-run the gate '
  + 'at the step that already does so for an unattended run, on every path and whatever the run, and take its answer '
  + 'about that commit.',
]);
