/**
 * Isomorphic data layer of the workbench page (P7b).
 *
 * Pure functions only: filters, the event-timeline join, the per-segment cap
 * flags and the `workbench_resolve` call text. They take the snapshot the
 * route hands over (see `p7-routes.ts`) and never fetch, so the page file
 * itself stays tiny and every branch is unit-testable without a host.
 */
import type { CollabRow, EventRow, HealthRow, IssueRow, JobRow, LedgerRow, PrRow, UiSnapshot } from './p7-routes.ts'

export type { CollabRow, EventRow, HealthRow, IssueRow, JobRow, LedgerRow, PrRow, UiSnapshot }

/** The page's own copy of the segment caps (asserted equal to `SEGMENT_CAPS` in tests). */
export const PAGE_CAPS = { pr: 500, issue: 500, ledger: 1000, jobs: 200, health: 200, agents: 72, collabLeads: 40, collabWorkers: 200 } as const
/** The event ceiling the route slices to (`EVENT_LIMIT`). */
export const PAGE_EVENT_LIMIT = 200

/** The four filters the boards expose. */
export interface Filters {
  readonly platform: string
  readonly prState: string
  readonly issueState: string
  readonly level: string
}

/** `all` means "no filter"; everything else is an exact match. */
const keep = (value: string, wanted: string): boolean => wanted === 'all' || value === wanted

/** Filter PR rows by platform and state. */
export function filterPr(rows: readonly PrRow[], filters: Filters): PrRow[] {
  return rows.filter((row) => keep(row.platform, filters.platform) && keep(row.state, filters.prState))
}

/** Filter issue rows by platform and state. */
export function filterIssue(rows: readonly IssueRow[], filters: Filters): IssueRow[] {
  return rows.filter((row) => keep(row.platform, filters.platform) && keep(row.state, filters.issueState))
}

/** The job-panel filters (source, last status, free-text query). */
export interface JobFilters {
  readonly source: string
  readonly status: string
  readonly query: string
}

/** Filter job rows by source, last status and a case-insensitive name/id query. */
export function filterJob(rows: readonly JobRow[], filters: JobFilters): JobRow[] {
  const query = filters.query.trim().toLowerCase()
  return rows.filter((row) => {
    if (!keep(row.sourceId, filters.source)) return false
    if (filters.status !== 'all' && (row.lastStatus ?? 'none') !== filters.status) return false
    if (query.length === 0) return true
    return `${row.name} ${row.jobId} ${row.sourceId}`.toLowerCase().includes(query)
  })
}

/** The distinct sources a job table holds (for the source filter options). */
export function sourcesOf(rows: readonly JobRow[]): string[] {
  return [...new Set(rows.map((row) => row.sourceId))].sort()
}

/** Filter events by level (the only filter the timeline applies). */
export function filterEvents(rows: readonly EventRow[], filters: Filters): EventRow[] {
  return rows.filter((row) => keep(row.level, filters.level))
}

/** The join key an error record's events carry (`subject.key === 'error/<recordId>'`). */
export function errorSubjectKey(recordId: string): string {
  return `error/${recordId}`
}

/**
 * The timeline of one record: events whose subject key is `error/<recordId>`,
 * newest first. Zero matches is a visible empty list, never an error.
 */
export function timelineOf(snapshot: UiSnapshot | null, recordId: string): EventRow[] {
  if (snapshot === null) return []
  return snapshot.events
    .filter((event) => event.subjectKey === errorSubjectKey(recordId))
    .sort((left, right) => right.at.localeCompare(left.at))
}

/** The newest event of a community row (`subjectKey === row.key`), or null. */
export function lastEventOf(snapshot: UiSnapshot | null, key: string): EventRow | null {
  if (snapshot === null) return null
  let newest: EventRow | null = null
  for (const event of snapshot.events) {
    if (event.subjectKey !== key) continue
    if (newest === null || event.at > newest.at) newest = event
  }
  return newest
}

/** True when a segment hit its row cap (the page shows the "truncated" mark). */
export function segmentTruncated(count: number, cap: number): boolean {
  return count >= cap
}

/** The record the drawer opens, or null when the row left the snapshot. */
export function recordOf(snapshot: UiSnapshot | null, recordId: string | null): LedgerRow | null {
  if (snapshot === null || recordId === null) return null
  return snapshot.ledger.find((row) => row.recordId === recordId) ?? null
}

/** The three actions the tool accepts. */
export const RESOLVE_ACTIONS = ['fix-applied', 'wontfix', 'reopen'] as const
export type ResolveAction = (typeof RESOLVE_ACTIONS)[number]

/** A note is clipped to 200 characters (the tool's own limit). */
export const NOTE_LIMIT = 200

/**
 * The `workbench_resolve` call text the form copies. The page never submits it:
 * the user pastes it into a tool call (D2/D13), so the text must be exactly the
 * tool's JSON argument, prefixed with the tool name.
 */
export function resolveCallText(recordId: string, action: string, note: string): string {
  const clipped = note.slice(0, NOTE_LIMIT)
  return `workbench_resolve ${JSON.stringify({ recordId, action, note: clipped })}`
}
