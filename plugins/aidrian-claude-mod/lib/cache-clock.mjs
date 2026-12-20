export function cacheWords(left, none, suffix) {
  if (left === null) return none;
  if (left <= 0) return 'cold';
  return `${Math.ceil(left / 60_000)}m${suffix}`;
}

export function cacheTone(left, ttl) {
  if (left === null || left <= 0) return 'cold';
  if (left <= ttl * 0.1) return 'error';
  if (left <= ttl * 0.25) return 'warning';
  return 'warm';
}
