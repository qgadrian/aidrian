// Shared by the bridge and the delivery hook. Parsing a marker grants no write permission.
export const CLAIMED_PATHS = 20;

export function reportRequest(input) {
  if (Object.hasOwn(input, 'agent_transcript_path') || Object.hasOwn(input, 'transcript_path')) return null;
  const request = input.handoff_request;
  if (!Number.isSafeInteger(request?.started_at) || request.started_at <= 0) return null;
  const { markers } = request;
  if (!Array.isArray(markers) || markers.length > CLAIMED_PATHS) return null;
  for (const value of markers) {
    if (typeof value !== 'string' || value.length > 4096 || /[\0\r\n]/u.test(value)) return null;
  }
  return request;
}

// The request that also authorizes the delivery write, or null. `settled: true` is the host's vouch for two things it
// alone can see and the hook cannot: that these markers came from the prompt of the dispatch that started the session
// now stopping, read at that launch and not from anything the child wrote, and that the turn ending gave its final
// report rather than failing or being cut short. The authority reaches the delivery write and nothing else: no other
// check reads this field, and a request without it permits reporting alone, which is what a host filling in `markers`
// by itself gets. Every path rule still decides where a write may land (delivery-check.mjs briefHandoffs).
export function deliveryRequest(input) {
  const request = reportRequest(input);
  return request?.settled === true ? request : null;
}

const MARKER_WORDS = String.raw`(?:handoff file:|\*\*handoff file:\*\*|\*\*handoff file\*\*:)`;
const HANDOFF_MARKER = new RegExp(String.raw`^\s*(?:[-*]\s+)?${MARKER_WORDS}(?<value>[\s\S]*)$`, 'iu');
const SENTENCE_MARKER = new RegExp(String.raw`[.!?;]\s+(?=${MARKER_WORDS})`, 'giu');

// Keep empty and invalid paths: the delivery check reports them to the dispatcher.
export function handoffMarkers(brief) {
  if (typeof brief !== 'string') return [];
  return brief.split('\n').flatMap((line) => markerPieces(line.replace(/\r$/u, '')))
    .map((piece) => HANDOFF_MARKER.exec(piece)).filter(Boolean).map(markedPath);
}

// A marker starts a line or sentence. Ignore later markers after a backtick: they may
// quote an example. This also skips markers after a stray backtick or quoted path.
function markerPieces(line) {
  const later = [...line.matchAll(SENTENCE_MARKER)].filter((match) => !line.slice(0, match.index).includes('`'));
  return [line, ...later.map((match) => line.slice(match.index + match[0].length))];
}

function markedPath(match) {
  const value = match.groups.value.trim();
  const quoted = /^`([^`]+)`/u.exec(value);
  return quoted ? quoted[1] : (value.split(/\s/u)[0] ?? '').replace(/[.,;:)]+$/u, '');
}
