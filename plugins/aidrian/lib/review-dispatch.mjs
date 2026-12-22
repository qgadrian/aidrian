// These loads can preserve a review already in progress, never start one.
export const reviewPreflight = name => name === 'knowledge' || name === 'pr-product-feedback';

// Only the direct CLI result is evidence. Never forward a brief, a command,
// repository text or a reviewer name to the model through the Stop hook.
export function reviewEvidence(command, output) {
  if (typeof command !== 'string' || !command.startsWith('aidrian pr review ') ||
      typeof output !== 'string' || output.length > 256 * 1024) return null;
  let result;
  try {
    result = JSON.parse(output);
  } catch {
    return null;
  }
  if (result?.status !== 'dispatch' && result?.status !== 'running') return null;
  const { status: kind, pr, repo, head, dispatch, stage, done, total } = result;
  if (!Number.isSafeInteger(pr) || pr < 1) return null;
  const plain = `aidrian pr review ${pr}`;
  if ((command !== plain && command !== `${plain} --with-bot`) ||
      typeof repo !== 'string' || !repo.trim() || typeof head !== 'string' || !/^[a-f0-9]{40}$/u.test(head)) return null;
  if (kind === 'running') {
    // Project plans may name their own stages. Only the public batch result
    // carries progress; the record's intermediate running marker does not.
    if ('dispatch' in result || typeof stage !== 'string' || !stage.trim() ||
        !Number.isSafeInteger(done) || !Number.isSafeInteger(total) || done < 0 || done >= total) return null;
  } else {
    if ('done' in result || 'total' in result || !Array.isArray(dispatch) || !dispatch.length) return null;
    if (!dispatch.every(item => item?.pr === pr && item.repo === repo && item.head === head &&
      typeof item.agent === 'string' && item.agent.trim() && typeof item.pass === 'string' && item.pass.trim())) return null;
  }
  return { kind, pr, head };
}
