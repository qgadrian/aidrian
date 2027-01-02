// `recordPass` as a session runs the record command a dispatch of `aidrian pr review` printed: with the digest of the
// review settings the pass was dispatched under (`--settings`, record.mjs settingsAnswered), read from its dispatch
// note, unless the test names its own. A pass no dispatch noted gets none, as a command the step never printed has none.
import { readLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { recordPass as record } from '../plugins/aidrian/lib/review/record.mjs';

export const printedSettings = (project, { pr, repo, pass }) => {
  try {
    return readLocalState(project, Number(pr), repo ?? null)?.dispatched?.[pass]?.settings ?? null;
  } catch {
    return null;
  }
};

export const recordPass = (project, args) => record(project, { settings: printedSettings(project, args), ...args });
