export const sessionId = value => typeof value === 'string' && /^ses_[a-zA-Z0-9]+$/u.test(value);

// The tool completed, not the child. Both native launch records must still say running.
export function dispatchRunning(result) {
  return result?.output?.status === 'running' && result.metadata?.status === 'running';
}

// Both structured result fields must identify the same child, including on resume.
export function dispatchedChild(result, args, root, caller) {
  const id = result?.output?.sessionID;
  return sessionId(id) && result.metadata?.sessionID === id && id !== root && id !== caller &&
    (args?.sessionID === undefined || args.sessionID === id) ? id : null;
}
