// The files of an attempt's drop folder, the one folder beside its clone a confined issue session writes and its run's
// gate reads (lib/project-result.mjs for the result, lib/project-feedback.mjs for a product feedback hand-over): each
// written owner-only through a temporary file, and read as untrusted, without following a link. It imports Node alone,
// so the product feedback command (pr-product-feedback.mjs), which the Bash and GitHub MCP hooks load through the merge
// guard, writes a hand-over without loading the run's gate: project-result.mjs, project-feedback.mjs, or
// project-run-gate.mjs, which test/project-feedback.test.mjs holds out of those hooks' imports.

import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

// The largest drop file read.
export const RESULT_CAP = 64 * 1024;
// The file a session hands its result over in, in its attempt's drop folder.
export const DROP_FILE = 'result.json';

const processUid = () => (typeof process.getuid === 'function' ? process.getuid() : null);

// Why the folder `dir` is not a plain folder of this user, or null: no link, no other kind of file, no other owner.
export function plainFolderProblem(dir) {
  let stat;
  try {
    stat = lstatSync(dir);
  } catch (error) {
    return `${dir} cannot be read (${error.code ?? 'no code'})`;
  }
  const uid = processUid();
  if (stat.isSymbolicLink() || !stat.isDirectory()) return `${dir} is not a plain folder`;
  if (Number.isInteger(uid) && stat.uid !== uid) return `${dir} belongs to another user`;
  return null;
}

// Writes `value`, the checked result of an issue's session, to `result.json` in its attempt's drop folder `drop`, or to
// the file `name` there, such as a product feedback hand-over (feedback-handover.mjs), owner-only, through a temporary
// file: null, or why it could not, with the temporary file removed, so a caller may try again. One readDrop would refuse
// as over RESULT_CAP is never written.
export function writeDrop(drop, value, name = DROP_FILE) {
  const folder = plainFolderProblem(drop);
  if (folder) return folder;
  const text = `${JSON.stringify(value, null, 2)}\n`;
  const bytes = Buffer.byteLength(text);
  if (bytes > RESULT_CAP) return `${name} would be ${bytes} bytes, over the ${RESULT_CAP} the run's gate reads, so nothing was written: give it shorter text`;
  const temporary = path.join(drop, `.${name}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' });
    renameSync(temporary, path.join(drop, name));
    return null;
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {}
    return `the drop folder ${drop} cannot be written (${error.code ?? 'no code'})`;
  }
}

// The result in the drop folder `drop`, or the file `name` there: { missing: true } when there is none yet, { value }
// when it is a regular file of this user with one link, under RESULT_CAP, holding JSON, or { problem }. Opened without
// following a link, and checked on the open file.
export function readDrop(drop, name = DROP_FILE) {
  const what = name === DROP_FILE ? 'the drop\'s result' : `the drop's ${name}`;
  let fd;
  try {
    fd = openSync(path.join(drop, name), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    return error.code === 'ENOENT' ? { missing: true } : { problem: `${what} cannot be opened as a file (${error.code ?? 'no code'})` };
  }
  try {
    const stat = fstatSync(fd);
    const uid = processUid();
    if (!stat.isFile()) return { problem: `${what} is not a regular file` };
    if (stat.nlink !== 1) return { problem: `${what} has ${stat.nlink} links` };
    if (Number.isInteger(uid) && stat.uid !== uid) return { problem: `${what} belongs to another user` };
    if (stat.size > RESULT_CAP) return { problem: `${what} is over ${RESULT_CAP} bytes` };
    const buffer = Buffer.alloc(stat.size);
    const read = readSync(fd, buffer, 0, stat.size, 0);
    return { value: JSON.parse(buffer.subarray(0, read).toString('utf8')) };
  } catch {
    return { problem: `${what} is not JSON` };
  } finally {
    closeSync(fd);
  }
}
