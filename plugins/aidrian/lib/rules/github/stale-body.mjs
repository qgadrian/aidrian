// Bash rule: a `gh issue` or `gh pr` call that posts text posts no body file last changed before this session began. Such
// a file holds an earlier session's text: the hooks name one body file per branch, so a write of the new text that failed,
// or that another rule blocked, leaves the old one there for the post that follows. That published an old comment twice.
//
// The file counts as changed at the later of its modification and status times. A body the same command line writes first,
// or feeds to gh, is this session's (pr-body `bodyRead` gives such a one no `changedAt`), so a copy of the file made on
// that line is the way to post an older text on purpose, and the rule needs no override. The session's start comes from
// the host's adapter (hosts `sessionStartedAt`); where it is not known, the call runs. It reads the config of no project, so it holds in
// every one, whatever repository the call names. It cannot tell a stale body this same session wrote, nor that a write
// on the line failed and gh ran past it, and reads only the calls
// `readBodyCall` does: not `gh pr review`, `gh release`, or `gh api`.

import { sessionStartedAt } from '../../hosts/index.mjs';
import { findProject } from '../../project.mjs';
import { shellWord } from '../../shell-lex.mjs';
import { bodyCalls, bodyRead, readBodyCall, TEXT_HEREDOC } from './pr-body.mjs';

// The deny reason for `command`, or null.
export function check(command, { cwd = process.cwd(), env = process.env, input = {} } = {}) {
  if (!/\bgh\b/u.test(command)) return null;
  const files = [];
  for (const { call, entry, written } of bodyCalls(command, cwd, readBodyCall, TEXT_HEREDOC)) {
    // Read now: `written` changes as the walk goes on. A person posts from the browser of `--web`.
    if (!call.bodyFile || call.help || call.web || call.dryRun || call.deleteLast) continue;
    // After `git push && cd <project> &&`, only `chained` names the folder gh runs in; neither is known after a `cd "$W"`.
    const { changedAt } = bodyRead(call, entry.folder ?? entry.chained, written);
    if (changedAt !== undefined) files.push({ call, changedAt, folders: [entry.folder, entry.chained, cwd] });
  }
  if (!files.length) return null;
  const began = sessionStartedAt(input, { env });
  if (began === null) return null;
  // The post's own folder counts too: a session opened outside a project posts from one after a `cd`, or with `env -C`.
  const stale = files.find(({ changedAt, folders }) => changedAt < began && folders.some((folder) => folder && findProject(folder)));
  return stale ? deny(stale, began) : null;
}

const at = (ms) => new Date(ms).toISOString();

function deny({ call, changedAt }, began) {
  const file = shellWord({ text: call.bodyFile.text, dynamic: false });
  return 'Blocked: the body file was last changed before this session began, so it holds an earlier session\'s text. ' +
    `\`${file}\` changed at ${at(changedAt)}, and the session began at ${at(began)}. ` +
    'A write of the new text that failed or was blocked leaves the old text there, and this call would post it. ' +
    `Write the new text in this same command, \`cat > ${file} <<'EOF' && gh …\`, so gh runs only when the write succeeded, or write it with the file tool, ` +
    'check that the write succeeded, and post in a later call. ' +
    `To post the older text on purpose, read it first, then copy it to a new file in the same command: \`cp ${file} <new file> && gh ${call.noun} ${call.subcommand} … --body-file <new file>\`.`;
}
