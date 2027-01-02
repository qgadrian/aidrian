// `recordPass` as a session runs the record command a dispatch of `aidrian pr review` printed: with the restart
// generation of the record it was dispatched from (`--generation`, record.mjs generationAnswered), unless the test
// names its own.
import { generationOf, readLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { recordPass as record } from '../plugins/aidrian/lib/review/record.mjs';

export const printedGeneration = (project, { pr, repo }) => {
  try {
    return generationOf(readLocalState(project, Number(pr), repo ?? null));
  } catch {
    return 0;
  }
};

export const recordPass = (project, args) => record(project, { generation: printedGeneration(project, args), ...args });
