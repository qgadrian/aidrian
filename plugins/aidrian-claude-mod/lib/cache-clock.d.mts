export function cacheTtlOf(tail: unknown): number | null
export function replyCacheTtl(tail: unknown, replyID: unknown): { found: boolean; ttl: number | null; source: 'written' | 'requested' | null }
export function cacheWords(left: number | null, none: string, suffix: string): string
export function cacheTone(left: number | null, ttl: number): 'cold' | 'error' | 'warning' | 'warm'
