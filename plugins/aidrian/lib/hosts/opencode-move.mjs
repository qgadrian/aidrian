// Translate only the native inner callback. A change is input to afterChanges, never
// permission to run a tool. The session must come from session.get, without a cwd fallback.
import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { infoRead } from './opencode-names.mjs';

export function sessionMove(event, session) {
  const { name, namespace } = infoRead(event?.info);
  if (event?.tool !== 'opencode_session_move' || event.codemode !== true ||
      namespace !== 'opencode.session' || name !== 'move') {
    return { refusal: 'Blocked: cannot identify a native OpenCode session move.' };
  }
  const { sessionID, input } = event;
  if (typeof sessionID !== 'string' || !/^ses_[a-zA-Z0-9]+$/u.test(sessionID) ||
      session?.id !== sessionID || (input?.sessionID !== undefined && input.sessionID !== sessionID)) {
    return { refusal: 'Blocked: cannot verify a move of the calling session.' };
  }
  const from = session.location?.directory;
  const to = input?.directory;
  const unresolved = { refusal: 'Blocked: cannot resolve the session move destination.' };
  if (typeof from !== 'string' || !path.isAbsolute(from) || typeof to !== 'string' ||
      !to.trim() || to.startsWith('~') || /^[^/]+:\//u.test(to)) return unresolved;
  try {
    // Check the spelling before normalization too: missing/.. and link/.. can
    // disappear in path.resolve even when the filesystem walk fails or differs.
    const target = path.resolve(from, to);
    const spelled = path.isAbsolute(to) ? to : `${from}${path.sep}${to}`;
    if (!statSync(from).isDirectory() || !statSync(target).isDirectory() ||
        realpathSync.native(from) !== from || realpathSync.native(spelled) !== target) return unresolved;
    return { change: { program: 'cd', from: [from], to: { text: target, dynamic: false }, shown: 'session move' } };
  } catch {
    return unresolved;
  }
}
