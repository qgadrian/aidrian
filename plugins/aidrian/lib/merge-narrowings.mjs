// The two narrowings a `configured` merge delivery (lib/guard-receipt.mjs mergeGuardDelivery) adds to the shared merge
// steps, as ONE text, written once and composed by both surfaces that carry them: the configured session start line
// (scripts/hook-session-start.mjs) and the configured skill notice (opencode/install.mjs). `command` is how the surface
// spells the harness command, which is the only part that differs between them.
//
// WHY THE START LINE CARRIES THEM, which is the whole reason this file exists. The notice heads the skill text an
// install delivers, and an install delivers no text for a skill a project supplies itself: a project can ship its own
// `pr-merge-when-green`, and then neither narrowing reaches that session through the notice. A project cannot replace
// this plugin's session start, so the start line reaches every session of a configured install whatever body it loads.
// Six review rounds answered that gap by stating a residual, which cannot end a `high` finding - a prior entry settles
// one at its severity and never above `medium`, and an accepted residual settles only a `low` - so the requirement
// moved to the surface that always arrives instead. Each sentence is stated once, here, and delivered on both.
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
