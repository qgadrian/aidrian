// Only the direct CLI result is evidence. Never forward a brief, a command,
// repository text or a reviewer name to the model through the Stop hook.
export function dispatchPull(command, output) {
  if (typeof command !== 'string' || !command.startsWith('aidrian pr review ') ||
      typeof output !== 'string' || output.length > 256 * 1024) return null;
  let result;
  try {
    result = JSON.parse(output);
  } catch {
    return null;
  }
  if (result?.status !== 'dispatch') return null;
  const { pr, repo, head, dispatch } = result;
  if (!Number.isSafeInteger(pr) || pr < 1 || command !== `aidrian pr review ${pr}` ||
      typeof repo !== 'string' || !repo.trim() || typeof head !== 'string' || !/^[a-f0-9]{40}$/u.test(head) ||
      !Array.isArray(dispatch) || !dispatch.length) return null;
  return dispatch.every(item => item?.pr === pr && item.repo === repo && item.head === head &&
    typeof item.agent === 'string' && item.agent.trim() && typeof item.pass === 'string' && item.pass.trim()) ? pr : null;
}
