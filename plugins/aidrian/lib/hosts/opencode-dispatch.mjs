// Both structured result fields must identify the same child, including on resume.
export const sessionId = value => typeof value === 'string' && /^ses_[a-zA-Z0-9]+$/u.test(value);

export function dispatchedChild(result, args, root, caller) {
  const id = result?.output?.sessionID;
  return sessionId(id) && result.metadata?.sessionID === id && id !== root && id !== caller &&
    (args?.sessionID === undefined || args.sessionID === id) ? id : null;
}
