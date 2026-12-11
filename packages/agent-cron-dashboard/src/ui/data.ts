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
export const PAGE_CAPS = { pr: 500, issue: 500, ledger: 1000, jobs: 200, health: 200, agents: 72, collabLeads: 400, collabWorkers: 400 } as const
/** The event ceiling the route slices to (`EVENT_LIMIT`). */
export const PAGE_EVENT_LIMIT = 2000

/** The filters the boards expose (plus the PR board's own repo picker). */
export interface Filters {
  readonly platform: string
  readonly prState: string
  readonly issueState: string
  readonly level: string
  /** PR board only: narrow to one repo. Absent (older callers) means `all`. */
  readonly prRepo?: string
}

/** `all` means "no filter"; everything else is an exact match. */
const keep = (value: string, wanted: string): boolean => wanted === 'all' || value === wanted

/** Filter PR rows by platform, state and repo. */
export function filterPr(rows: readonly PrRow[], filters: Filters): PrRow[] {
  const repo = filters.prRepo ?? 'all'
  return rows.filter((row) => keep(row.platform, filters.platform) && keep(row.state, filters.prState) && keep(row.repo, repo))
}

/** The distinct repos a PR table holds, sorted, for the repo picker. */
export function reposOf(rows: readonly PrRow[]): string[] {
  return [...new Set(rows.map((row) => row.repo))].sort()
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

/** Lead states that mean "this session is not doing anything right now". */
const COLLAB_DORMANT = new Set(['idle', 'done', 'completed', 'unknown'])

/**
 * A session that runs the owner's discipline (a 主控): an interactive lead whose
 * own words say 派单/主控/OMO, or any lead that was started by hand.
 */
export function collabIsMainControl(row: CollabRow): boolean {
  const title = (row.leadTitle ?? '').trim()
  // 探针、玩具、外审派发单都不是主控：它们只是某个主控派出去的一次调用。
  if (/^(test|models|你好|在吗|只回复.*|回复.*|回答.*|执行纪律问答.*)$/.test(title)) return false
  if (/PROBE_OK|Reply with exactly/i.test(title)) return false
  if (/外审|派发|Round \d/.test(title)) return false
  // 只有带 OMO 纪律痕迹的会话才是主控：启动令 / 派单 / 交接卡 / 接续卡 / 批台账，
  // 或者 cwd 里真落了 .omo（probe 才会给出 digest）。用户在机器上顺手开的问答、
  // 探针、npm 发布、读盘会话不是主控，别占主控行（2026-12-11 主控 4/5 就是这么冒出来的）。
  if (row.leadDigest != null && row.leadDigest !== '') return true
  const words = `${title}\n${row.leadFirstPrompt ?? ''}`
  return /主控|派单|OMO|Heavy|启动令|交接卡|接续卡|提示词已就绪|批台账/i.test(words)
}

/**
 * A lead counts as active while it runs, waits on something, or owns workers.
 *
 * `forced` holds the lead ids the caller has already ruled "unfinished, so it
 * counts as running" (the freshest 主控 session of a machine whose 主控台账 has
 * not reached the PR stage). The owner's rule: a run that has not finished the
 * discipline is unfinished — stalled, blocked or dead still counts as running.
 * @param row - the lead.
 * @param forced - lead ids to count as running regardless of their own state.
 * @returns whether the row belongs to the active scope.
 */
export function collabIsActive(row: CollabRow, forced?: ReadonlySet<string>): boolean {
  if (forced !== undefined && forced.has(`${row.machine.toLowerCase()}\u0000${row.leadId}`)) return true
  // The probe's own heartbeat decides when it reported one: a session that has
  // not been written for 45 minutes is idle even if it still claims "running",
  // and a childless session written a minute ago is active even if it is quiet.
  if (row.leadActive !== null && row.leadActive !== undefined) return row.leadActive
  if (row.workers.length > 0) return true
  return !COLLAB_DORMANT.has(row.leadState)
}

/** One collab scope: `active` = what runs now, `all` = also the idle archive. */
export type CollabScope = 'active' | 'all'

/** The graph input after scoping, with the counts the header has to name. */
export interface CollabSlice {
  readonly rows: CollabRow[]
  /** Idle sessions hidden by the `active` scope. */
  readonly hidden: number
  /** Rows folded away because they repeat the same directory+title. */
  readonly merged: number
  readonly total: number
}

/** Two sessions share a directory and a title: the archive shows one box, not six. */
function collabDupKey(row: CollabRow): string {
  return `${row.machine}\u0000${row.leadTitle ?? ''}\u0000${row.leadCwd ?? ''}`
}

/**
 * Scope and de-duplicate the collab rows.
 *
 * Only dormant sessions are folded: a live lead — running, waiting, or owning
 * workers — is always its own box, even when it shares a directory and a title
 * with another live lead (两个同名目录的 active 会话是两个真会话). Childless
 * repeats of the same `machine/title/cwd` collapse to the freshest one.
 * @param rows - the snapshot's collab segment.
 * @param scope - `active` hides dormant sessions, `all` keeps them.
 * @returns the rows to draw plus the hidden/merged counts.
 */
export function collabScoped(rows: readonly CollabRow[], scope: CollabScope, forced?: ReadonlySet<string>): CollabSlice {
  const kept = new Map<string, CollabRow>()
  let merged = 0
  for (const row of rows) {
    // Live rows get an identity of their own; only the idle archive is folded.
    const key = collabIsActive(row, forced) ? `${collabDupKey(row)}\u0000${row.leadId}` : collabDupKey(row)
    const previous = kept.get(key)
    if (previous === undefined) {
      kept.set(key, row)
      continue
    }
    merged += 1
    if (String(row.leadLastActivityAt ?? '') > String(previous.leadLastActivityAt ?? '')) kept.set(key, row)
  }
  const deduped = [...kept.values()]
  const active = deduped.filter((row) => collabIsActive(row, forced))
  const scoped = scope === 'all' ? deduped : active
  return { rows: scoped, hidden: scope === 'all' ? 0 : deduped.length - active.length, merged, total: deduped.length }
}

/** The last two path segments of a working directory (what a node can spell out). */
export function cwdTail(cwd: string | null): string {
  if (cwd === null || cwd.length === 0) return ''
  const parts = cwd.split('/').filter((part) => part.length > 0)
  return parts.slice(-2).join('/')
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

/** One stage of the owner's execution discipline (作战全景图, from 主控台账). */
export interface CampaignStageRow {
  readonly id: string
  readonly label: string
  readonly status: string
  readonly rows: number
  readonly rounds: number
  readonly p0: number
  readonly p1: number
  readonly p2: number
  readonly p3: number
  readonly executors: readonly string[]
  readonly at: string | null
  readonly spentSec: number | null
  readonly evidence: string | null
  readonly ownerGo: boolean
}

/** One batch of the 主控台账 (作战全景图). */
export interface CampaignRow {
  readonly sourceId: string
  readonly machine: string
  readonly batch: string
  readonly file: string
  readonly current: string
  /** 走到第几步，一处算好三处用。 */
  readonly stepNo?: number
  readonly updatedAt: string
  readonly ageHours: number | null
  readonly rows: number
  readonly stages: readonly CampaignStageRow[]
  readonly revise: readonly { readonly at: string | null; readonly text: string; readonly status: string }[]
  readonly prs: readonly { readonly number: number; readonly url: string | null }[]
  /** The machine kept no 主控台账; the batch is read off its report files. */
  readonly inferred?: boolean
  /** `MM-DD HH:MM｜name`, newest first. */
  readonly evidence?: readonly string[]
}
