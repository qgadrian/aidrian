// The one check of an attribution value: the commit and pull request formatter (attribution.mjs) and the OpenCode
// bridge's per-request host version (opencode/session-hooks.mjs) both use it, so the start text, the commit guard and
// each request agree on what counts. A leaf with no import, so the bridge may load it.

// A value that fits on one trailer line and inside single quotes in the hint.
export const SAFE = /^[\w.:@/[\] -]+$/u;
export const text = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

// `value` trimmed when it is text the check accepts, else null.
export const attributionValue = (value) => {
  const trimmed = text(value);
  return trimmed && SAFE.test(trimmed) ? trimmed : null;
};
