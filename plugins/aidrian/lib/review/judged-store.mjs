// The judged store, `<state>/judged/<sha256 of the mark>`: one file per stand-in judge's mark (residual-filed.mjs
// judgeMark), made once and never removed, so "one judge a head" rests on nothing a project run's confined session can
// write. The review record is one of its work folders, and the dispatch log rotates its rows away. The sandbox never
// grants this folder, lib/unattended-write.mjs refuses it to the file tools and the shell, and nothing rotates or prunes
// it. Only file and path imports, so the guard that names the folder loads nothing more.

import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import path from 'node:path';

import { writeOwnText } from '../fs.mjs';
import { stateDir } from '../project.mjs';

// The store's folder in a state folder; lib/unattended-write.mjs guards it by this name.
export const JUDGED_FOLDER = 'judged';

// The store file of `mark`, whose name holds none of the mark's own text.
export const judgedFile = (project, config, mark) => path.join(stateDir(project, { config }), JUDGED_FOLDER, createHash('sha256').update(mark).digest('hex'));

// Whether `mark` was taken. A link there counts, and a folder that cannot be read throws.
export const isJudged = (project, config, mark) => lstatSync(judgedFile(project, config, mark), { throwIfNoEntry: false }) !== undefined;

// Takes `mark` in `project`'s state folder under `config`, by an exclusive create that follows no link, in a folder of
// this user's alone: true when this call took it, false when it was taken already. Throws when it can be neither.
export function takeJudged(project, config, mark) {
  const file = judgedFile(project, config, mark);
  if (writeOwnText(file, `${mark}\n`, { exclusive: true })) return true;
  if (isJudged(project, config, mark)) return false;
  throw new Error(`the judge's one-time mark ${file} cannot be made`);
}
