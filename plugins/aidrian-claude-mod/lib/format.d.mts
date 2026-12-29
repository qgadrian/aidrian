// The types of format.mjs, for the hooks' type check.

export type Part = { text: string; color: string }
export type Segment = { id: 'unavailable' | 'handoff' | 'changes' | 'harness' | 'progress'; parts: Part[] }
export type Row = { parts: Part[]; link: string | null }

export const DISPLAY_CAPS: Readonly<{ title: number; name: number; path: number }>
export function displayText(text: unknown, cap?: number): string
export const COLORS: Readonly<Record<'quiet' | 'offer' | 'due' | 'reminded' | 'ceiling' | 'armed' | 'text' | 'muted' | 'passed' | 'failed' | 'pending' | 'merged' | 'unavailable', string>>
export const FORGES: Readonly<Record<string, Readonly<{ change: string; one: string; many: string; isLink: (row: Record<string, unknown>) => boolean }>>>
export const SECTION_COUNT: number
export function unavailableParts(errors: unknown): Part[]
export function handoffParts(handoff: unknown): Part[]
export const SUMMARY_BUDGET: number
export const LISTED_CHANGES: number
export function changesParts(prs: unknown): Part[]
export function changesHeading(prs: unknown): Part[]
export function harnessParts(snapshot: { lessons?: unknown; decisions?: unknown; worktrees?: unknown; audits?: unknown }): Part[]
export function progressParts(progress: unknown, review?: unknown): Part[]
export function bandSegments(snapshot: unknown): Segment[]
export function plainText(segments: Segment[]): string
export function changeRows(prs: unknown): Row[]
export function isIssueLink(url: unknown, key: unknown): boolean
export function ticketRow(ticket: unknown, issue?: { title?: string; status?: string; url?: string } | null): Row | null
export const MAX_TICKETS: number
export const LISTED_TICKETS: number
export function ticketsOf(snapshot: unknown): Record<string, unknown>[]
export function ticketRows(tickets: unknown, issues?: unknown): Row[]
export function ticketsSummary(rows: Row[]): { listed: Row[]; more: number }
export function alertText(alert?: { text?: string; title?: string }): { text: string; title: string }
export const NOTICES: Readonly<Record<'missing' | 'no-node' | 'refused' | 'failed' | 'timed-out' | 'off', string>>
export function noticeOf(result: unknown): string | null
