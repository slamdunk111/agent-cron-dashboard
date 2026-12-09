/**
 * Workbench read side (P7): the storage-domain tables projected into one
 * `UiSnapshot`, and the read-only JSON route that hands it to the page.
 *
 * The module owns three exports the plan names: {@link DomainTables} (the
 * table surface a snapshot is computed from), {@link snapshotOf} (a pure
 * projection, so the mapping is unit-testable without a host), and
 * {@link mountP7} (registers `GET|HEAD /workbench/ui-snapshot.json` and
 * returns a synchronous disposer).
 *
 * Rules the projection keeps:
 * - the ledger is a ≤6 key projection per row: samples/message text never
 *   leave the storage domain, and any text that does is masked once more;
 * - a domain that cannot be read lands in `missing[]` instead of throwing;
 * - `workbench_events` is keyed by the codec P6 writes (P6 encoded) or the
 *   literal `<at>|<subjectKey>|<kind>|<n>` P4/P5 write; both are decoded
 *   through `decodeEventKey`, and the decoded segments must agree with the
 *   event body or the row is dropped.
 */
import type { ChangeEvent } from '../../../../contracts/events.ts'
import type { CampaignRow, CampaignStageRow } from './data.ts'
import type { AgentCollabRecord, AgentLedgerRecord, AgentSessionRecord, FleetJobRecord, IssueRecord, IssueSnapshot, PrSnapshot, SourceHealth } from '../../../../contracts/records.ts'
import { maskSecrets } from '../fleet/secret-mask.ts'
import { ciModeOf, type CiMode, type CiSpec } from '../community/ci.ts'
import { decodeEventKey } from '../fleet/event-key.ts'

/** Route path the page (P7b) and the probe fetch the snapshot from. */
export const SNAPSHOT_PATH = '/workbench/ui-snapshot.json'
/** How many events the snapshot carries (newest first). */
export const EVENT_LIMIT = 2000
/** Upper bound of the serialized snapshot; a bigger body sets `truncated`. */
export const SNAPSHOT_MAX_BYTES = 1_048_576
/** Per-segment row caps (the whole body has no hard ceiling; each segment is bounded). */
export const SEGMENT_CAPS = { pr: 500, issue: 500, ledger: 1000, jobs: 200, health: 200, agents: 72, collabLeads: 400, collabWorkers: 400 } as const

/** One table as the storage domain hands it over. */
interface Table<T> {
  get(key: string): T | undefined
  keys(): readonly string[]
}

/** The six tables a snapshot reads (`workbench_snapshot_pr/pr` is named `snapshots` in its domain). */
export interface DomainTables {
  readonly pr: Table<PrSnapshot>
  readonly issue: Table<IssueSnapshot>
  readonly jobs: Table<FleetJobRecord>
  readonly errors: Table<IssueRecord>
  readonly events: Table<ChangeEvent>
  readonly health: Table<SourceHealth>
  /** P9: optional agent-session table (absent when no agent-status source is configured). */
  readonly agentSessions?: Table<AgentSessionRecord>
  /** Collab graph table (absent when no agent-status source is configured). */
  readonly agentCollab?: Table<AgentCollabRecord>
  /** Campaign ledgers (作战全景图), absent when no ledger was ever read. */
  readonly agentLedger?: Table<AgentLedgerRecord>
}

/** The domain name → table name spelling every P4/P5/P6 mount already uses. */
export const DOMAIN_NAMES = {
  pr: { domain: 'workbench_snapshot_pr', table: 'snapshots' },
  issue: { domain: 'workbench_snapshot_issue', table: 'snapshots' },
  jobs: { domain: 'workbench_fleet_jobs', table: 'jobs' },
  errors: { domain: 'workbench_fleet_errors', table: 'records' },
  events: { domain: 'workbench_events', table: 'events' },
  health: { domain: 'workbench_fleet_health', table: 'health' },
  agentSessions: { domain: 'workbench_fleet_agent_sessions', table: 'sessions' },
  agentCollab: { domain: 'workbench_agent_collab', table: 'collab' },
  agentLedger: { domain: 'workbench_agent_ledger', table: 'ledger' },
} as const

/** One pull/merge request row (contract fields only). */
export interface PrRow {
  readonly key: string
  readonly platform: string
  readonly repo: string
  readonly number: number
  readonly title: string
  readonly state: string
  readonly draft: boolean
  readonly mergeability: string
  readonly reviewDecision: string
  readonly checksRollup: string
  /**
   * Where the rollup comes from: the platform's own checks, a private command,
   * nothing usable (`no-endpoint`), or nothing declared.
   */
  readonly ciMode?: CiMode
  /** What a private CI read, e.g. `forecast-model-migration-ut-fast #373 成功`. */
  readonly ciDetail?: string
  /** Reviewers the merge gate waits on (real names, never "platform N/A"). */
  readonly reviewers?: readonly string[]
  /** Comments on the thread. */
  readonly commentCount?: number
  /** When the host last touched the PR (the honest "最近更新"). */
  readonly updatedAt?: string
  readonly lastSeenAt: string
}

/** One issue row (contract fields only). */
export interface IssueRow {
  readonly key: string
  readonly platform: string
  readonly repo: string
  readonly number: number
  readonly title: string
  readonly state: string
  readonly labels: readonly string[]
  readonly assignees: readonly string[]
  readonly comments: number
  readonly lastCommentBy: string | null
  readonly lastCommentAt: string | null
  readonly updatedAt: string
}

/** One ledger row: **six** top-level keys, no sample text. */
export interface LedgerRow {
  readonly recordId: string
  readonly state: string
  readonly severity: string
  readonly count: number
  readonly lastSeen: string
  readonly analysisState: string
}

/** One job row. */
export interface JobRow {
  readonly sourceId: string
  readonly jobId: string
  readonly name: string
  readonly schedule: string | null
  readonly lastRunAt: string | null
  readonly lastStatus: string | null
  readonly greenStreak: number
  /** What the job does, in words. */
  readonly description?: string | null
  /** Newest-first outcomes of the last runs (≤10). */
  readonly recentRuns?: readonly { readonly at: string; readonly status: string }[]
  readonly collectedAt: string
}

/** One health row. */
export interface HealthRow {
  readonly sourceId: string
  readonly state: string
  readonly latencyMs: number | null
  readonly checkedAt: string
  readonly consecutiveFailures: number
  readonly message: string | null
}

/** One agent-session row (P9): four-state badge plus the card columns of 詳設 §6.5. */
export interface AgentRow {
  readonly sourceId: string
  readonly machine: string
  readonly engine: string
  readonly sessionId: string
  readonly state: string
  readonly title: string | null
  readonly model: string | null
  readonly lastActivityAt: string
  readonly heartbeatAt: string | null
  readonly tokensToday: number | null
  readonly waitingOn: string | null
}

/** One event row (body values, decoded from the key). */
export interface EventRow {
  readonly at: string
  readonly subjectKey: string
  readonly kind: string
  readonly level: string
  readonly summary: string
  readonly index: number
}

/** The whole read model. */
export interface UiSnapshot {
  readonly at: string
  readonly community: { readonly pr: readonly PrRow[]; readonly issue: readonly IssueRow[] }
  readonly fleet: { readonly health: readonly HealthRow[]; readonly jobs: readonly JobRow[] }
  readonly ledger: readonly LedgerRow[]
  /** P9: the agent-status segment; optional so every P7 snapshot literal stays valid. */
  readonly agents?: readonly AgentRow[]
  /** Collab graph segment (lead -> worker edges); optional like `agents`. */
  readonly collab?: readonly CollabRow[]
  /** 作战全景图: the OMO 主控台账, one row per batch, newest first. */
  readonly campaign?: readonly CampaignRow[]
  readonly events: readonly EventRow[]
  readonly missing: readonly string[]
  readonly truncated: boolean
}

/** One collab-graph lead row with its worker list. */
export interface CollabRow {
  readonly sourceId: string
  readonly machine: string
  readonly leadId: string
  readonly leadTitle: string | null
  readonly leadModel: string | null
  readonly leadState: string
  /** Lead working directory (what the box in the graph actually is). */
  readonly leadCwd: string | null
  /** ISO 8601 of the session's first record, or null. */
  readonly leadStartedAt: string | null
  /** How the session was opened (`interactive` = a human typed it), or null. */
  readonly leadOrigin: string | null
  /** Clipped first human prompt of the session (who started it and why), or null. */
  readonly leadFirstPrompt: string | null
  readonly leadLastSay: string | null
  readonly leadStageText: string | null
  readonly leadStageEvidence: string | null
  readonly leadDigest: string | null
  readonly leadLastUser: string | null
  readonly leadLastActivityAt: string | null
  /** Written inside the active window: this session is running right now. */
  readonly leadActive?: boolean | null
  readonly waitingChildren: number | null
  readonly waitingBackground: number | null
  readonly waitingHuman: number | null
  readonly truncated: boolean
  readonly workers: readonly {
    readonly taskId: string | null
    readonly name: string | null
    readonly category: string | null
    readonly model: string | null
    readonly status: string | null
    readonly depth: number | null
    readonly startedAt: string | null
    readonly terminalAt: string | null
    readonly lastActivityAt: string | null
  }[]
}

/** Codes the `${}</>` of a snapshot body carries, so tests can prove the shape. */
export const LEDGER_KEYS = ['recordId', 'state', 'severity', 'count', 'lastSeen', 'analysisState'] as const

/** Byte length of the serialized snapshot (the ceiling is judged on this). */
function byteLength(value: UiSnapshot): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

/** Collect one table's keyed rows, or null when the domain is not open. */
function keyedRowsOf<T>(table: Table<T> | undefined): Array<{ key: string; event: T }> | null {
  if (table === undefined) return null
  const out: Array<{ key: string; event: T }> = []
  for (const key of table.keys()) {
    const row = table.get(key)
    if (row !== undefined) out.push({ key, event: row })
  }
  return out
}

/** Collect one table's rows, or null when the domain is not open. */
function rowsOf<T>(table: Table<T> | undefined): T[] | null {
  if (table === undefined) return null
  const out: T[] = []
  for (const key of table.keys()) {
    const row = table.get(key)
    if (row !== undefined) out.push(row)
  }
  return out
}

/** Build the key a snapshot row reports (the storage key the page matches on). */
function keyOf(row: { platform: string; owner: string; repo: string; number: number }): string {
  return `${row.platform}/${row.owner}/${row.repo}/${String(row.number)}`
}

/**
 * Project the six tables into one snapshot.
 * @param tables - opened tables (`p7Tables(service)` hands them over).
 * @param now - generation instant (injected for tests).
 */
export function snapshotOf(
  tables: Partial<DomainTables>,
  now = new Date(),
  ciPlan?: Readonly<Record<string, CiSpec>>,
): UiSnapshot {
  const missing: string[] = []

  const prRows = rowsOf(tables.pr)
  if (prRows === null) missing.push('workbench_snapshot_pr')
  const issueRows = rowsOf(tables.issue)
  if (issueRows === null) missing.push('workbench_snapshot_issue')
  const jobRows = rowsOf(tables.jobs)
  if (jobRows === null) missing.push('workbench_fleet_jobs')
  const errorRows = rowsOf(tables.errors)
  if (errorRows === null) missing.push('workbench_fleet_errors')
  const eventEntries = keyedRowsOf(tables.events)
  if (eventEntries === null) missing.push('workbench_events')
  const healthRows = rowsOf(tables.health)
  if (healthRows === null) missing.push('workbench_fleet_health')
  const agentRows = rowsOf(tables.agentSessions)
  if (agentRows === null) missing.push('workbench_fleet_agent_sessions')
  const ledgerRows = rowsOf(tables.agentLedger)
  const collabRows = rowsOf(tables.agentCollab)
  if (collabRows === null) missing.push('workbench_agent_collab')

  const pr: PrRow[] = (prRows ?? []).map((row) => ({
    key: keyOf(row),
    platform: row.platform,
    repo: `${row.owner}/${row.repo}`,
    number: row.number,
    title: maskSecrets(row.title),
    state: row.state,
    draft: row.draft,
    mergeability: row.mergeability,
    reviewDecision: row.reviewDecision,
    checksRollup: row.checksRollup,
    // A GitCode repo without a private CI command reads `no-endpoint`: its API
    // really has no checks endpoint (measured), so "未配置" would blame the user.
    ciMode: ciModeOf(ciPlan, { platform: row.platform, owner: row.owner, repo: row.repo }),
    ciDetail: row.checksDetail,
    reviewers: row.reviewers ?? [],
    commentCount: row.commentCount ?? 0,
    updatedAt: row.updatedAt,
    lastSeenAt: row.lastSeenAt,
  })).sort((left, right) => left.key.localeCompare(right.key))

  const issue: IssueRow[] = (issueRows ?? []).map((row) => ({
    key: keyOf(row),
    platform: row.platform,
    repo: `${row.owner}/${row.repo}`,
    number: row.number,
    title: maskSecrets(row.title),
    state: row.state,
    labels: row.labels,
    assignees: row.assignees,
    comments: row.comments,
    lastCommentBy: row.lastCommentBy,
    lastCommentAt: row.lastCommentAt,
    updatedAt: row.updatedAt,
  })).sort((left, right) => left.key.localeCompare(right.key))

  // Un-resolved first: the display order is fixed here and differs from the
  // contract declaration order on purpose (a record waiting on a repair is
  // what the reader opens first).
  const ORDER = ['open', 'reopened', 'analyzed', 'fix-applied', 'verified-resolved', 'closed-wontfix']
  const ledger: LedgerRow[] = (errorRows ?? []).map((row) => ({
    recordId: maskSecrets(row.recordId),
    state: row.state,
    severity: row.severity,
    count: row.count,
    lastSeen: row.lastSeen,
    analysisState: row.analysis.state,
  })).sort((left, right) =>
    ORDER.indexOf(left.state) - ORDER.indexOf(right.state) || right.lastSeen.localeCompare(left.lastSeen))

  const health: HealthRow[] = (healthRows ?? []).map((row) => ({
    sourceId: row.sourceId,
    state: row.state,
    latencyMs: row.latencyMs,
    checkedAt: row.checkedAt,
    consecutiveFailures: row.consecutiveFailures,
    message: row.message === null ? null : maskSecrets(row.message),
  })).sort((left, right) => left.sourceId.localeCompare(right.sourceId))

  const campaign: CampaignRow[] = (ledgerRows ?? []).map((row) => ({
    sourceId: row.sourceId,
    machine: row.machine,
    batch: row.batch,
    file: row.file,
    current: row.current,
    updatedAt: row.updatedAt,
    ageHours: row.ageHours ?? null,
    rows: row.rows,
    stages: row.stages.map((stage) => ({
      id: stage.id,
      label: stage.label,
      status: stage.status,
      rows: stage.rows,
      rounds: stage.rounds ?? 0,
      p0: stage.p0,
      p1: stage.p1,
      p2: stage.p2,
      p3: stage.p3,
      executors: stage.executors,
      at: stage.at,
      spentSec: stage.spentSec,
      evidence: stage.evidence === null ? null : maskSecrets(stage.evidence),
      ownerGo: stage.ownerGo,
    })),
    revise: row.revise.map((entry) => ({ at: entry.at, text: maskSecrets(entry.text), status: entry.status })),
    prs: row.prs.map((entry) => ({ number: entry.number, url: entry.url })),
    ...(row.inferred === true ? { inferred: true, evidence: row.evidence ?? [] } : {}),
  })).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))

  const collab: CollabRow[] = (collabRows ?? []).map((row) => ({
    sourceId: row.sourceId,
    machine: row.machine,
    leadId: row.leadId,
    leadTitle: row.leadTitle === null ? null : maskSecrets(row.leadTitle),
    leadModel: row.leadModel === null ? null : maskSecrets(row.leadModel),
    leadState: row.leadState,
    leadCwd: row.leadCwd === null || row.leadCwd === undefined ? null : maskSecrets(row.leadCwd),
    leadStartedAt: row.leadStartedAt ?? null,
    leadOrigin: row.leadOrigin ?? null,
    leadFirstPrompt: row.leadFirstPrompt === null || row.leadFirstPrompt === undefined ? null : maskSecrets(row.leadFirstPrompt),
    leadLastSay: row.leadLastSay === null || row.leadLastSay === undefined ? null : maskSecrets(row.leadLastSay),
    leadStageText: row.leadStageText === null || row.leadStageText === undefined ? null : maskSecrets(row.leadStageText),
    leadStageEvidence: row.leadStageEvidence === null || row.leadStageEvidence === undefined ? null : row.leadStageEvidence,
    leadDigest: row.leadDigest === null || row.leadDigest === undefined ? null : row.leadDigest,
    leadLastUser: row.leadLastUser === null || row.leadLastUser === undefined ? null : maskSecrets(row.leadLastUser),
    leadLastActivityAt: row.leadLastActivityAt,
    // The probe's heartbeat, straight through: the client hides what is idle.
    leadActive: row.leadActive ?? null,
    waitingChildren: row.waitingChildren,
    waitingBackground: row.waitingBackground,
    waitingHuman: row.waitingHuman,
    truncated: row.truncated,
    workers: row.workers.map((worker) => ({
      taskId: worker.taskId,
      name: worker.name === null ? null : maskSecrets(worker.name),
      category: worker.category,
      model: worker.model === null ? null : maskSecrets(worker.model),
      status: worker.status,
      depth: worker.depth,
      startedAt: worker.startedAt,
      terminalAt: worker.terminalAt,
      lastActivityAt: worker.lastActivityAt,
    })),
  })).sort((left, right) =>
    `${left.sourceId}/${left.leadId}`.localeCompare(`${right.sourceId}/${right.leadId}`) ||
    (right.leadLastActivityAt ?? '').localeCompare(left.leadLastActivityAt ?? ''))

  const agents: AgentRow[] = (agentRows ?? []).map((row) => ({
    sourceId: row.sourceId,
    machine: row.machine,
    engine: row.engine,
    sessionId: maskSecrets(row.sessionId),
    state: row.state,
    title: row.title === null ? null : maskSecrets(row.title),
    model: row.model === null ? null : maskSecrets(row.model),
    lastActivityAt: row.lastActivityAt,
    heartbeatAt: row.heartbeatAt,
    tokensToday: row.tokensToday,
    waitingOn: row.waitingOn === null ? null : maskSecrets(row.waitingOn),
  })).sort((left, right) =>
    `${left.sourceId}/${left.engine}`.localeCompare(`${right.sourceId}/${right.engine}`) ||
    right.lastActivityAt.localeCompare(left.lastActivityAt))

  const jobs: JobRow[] = (jobRows ?? []).map((row) => ({
    sourceId: row.sourceId,
    jobId: row.jobId,
    name: maskSecrets(row.name),
    schedule: row.schedule,
    lastRunAt: row.lastRunAt,
    lastStatus: row.lastStatus,
    greenStreak: row.greenStreak,
    description: row.description ?? null,
    recentRuns: row.recentRuns ?? [],
    collectedAt: row.collectedAt,
  })).sort((left, right) => `${left.sourceId}/${left.jobId}`.localeCompare(`${right.sourceId}/${right.jobId}`))

  const events: EventRow[] = []
  for (const entry of eventEntries ?? []) {
    const decoded = decodeRow(entry.key, entry.event)
    if (decoded === null) continue
    events.push({
      at: entry.event.at,
      subjectKey: decoded.subjectKey,
      kind: entry.event.kind,
      level: entry.event.level,
      summary: maskSecrets(entry.event.summary),
      index: decoded.index,
    })
  }
  events.sort((left, right) => right.at.localeCompare(left.at))
  const kept = events.slice(0, EVENT_LIMIT)

  // The ceiling is enforced on the whole body: events are dropped from the tail
  // until the serialized snapshot fits, and `truncated` says so.
  let sized: UiSnapshot = {
    at: now.toISOString(),
    community: { pr: pr.slice(0, SEGMENT_CAPS.pr), issue: issue.slice(0, SEGMENT_CAPS.issue) },
    fleet: { health: health.slice(0, SEGMENT_CAPS.health), jobs: jobs.slice(0, SEGMENT_CAPS.jobs) },
    ledger: ledger.slice(0, SEGMENT_CAPS.ledger),
    agents: agents.slice(0, SEGMENT_CAPS.agents),
    collab: collab.slice(0, SEGMENT_CAPS.collabLeads),
    campaign: campaign.slice(0, 12),
    events: kept,
    missing,
    // The event list is a window (newest first) and never makes the header say
    // "truncated": only a segment that lost rows does.
    truncated:
      pr.length > SEGMENT_CAPS.pr ||
      issue.length > SEGMENT_CAPS.issue ||
      ledger.length > SEGMENT_CAPS.ledger ||
      jobs.length > SEGMENT_CAPS.jobs ||
      health.length > SEGMENT_CAPS.health ||
      // `agents` is not rendered by any board; its cap must not make the header
      // claim the page is truncated (the probe reports hundreds of sessions).
      collab.length > SEGMENT_CAPS.collabLeads ||
      collab.reduce((sum, row) => sum + row.workers.length, 0) > SEGMENT_CAPS.collabWorkers,
  }
  let eventCount = kept.length
  if (byteLength(sized) > SNAPSHOT_MAX_BYTES) {
    // One measurement of the event-free body, then a proportional cut. The
    // events can be hundreds of kilobytes each, so a per-event walk (or a
    // binary search) would serialize the whole body dozens of times.
    const base = byteLength({ ...sized, events: [] })
    const total = byteLength(sized)
    const room = SNAPSHOT_MAX_BYTES - base
    const share = total - base
    const guess = share <= 0 || room <= 0 ? 0 : Math.floor((kept.length * room) / share)
    eventCount = Math.max(0, Math.min(kept.length, guess) - 1)
    sized = { ...sized, events: kept.slice(0, eventCount), truncated: true }
    while (eventCount > 0 && byteLength(sized) > SNAPSHOT_MAX_BYTES) {
      eventCount = Math.floor(eventCount * 0.9)
      sized = { ...sized, events: kept.slice(0, eventCount), truncated: true }
    }
    // A body that cannot fit even with no events sheds the campaign tail too.
    while (eventCount === 0 && byteLength(sized) > SNAPSHOT_MAX_BYTES && (sized.campaign?.length ?? 0) > 0) {
      sized = { ...sized, campaign: (sized.campaign ?? []).slice(0, (sized.campaign?.length ?? 0) - 1) }
    }
  }
  return sized
}

/**
 * Decode the storage key of one event row and check it against the body.
 * @param key - the `workbench_events` key (P6 encoded or P4/P5 literal).
 * @param event - the body stored under that key.
 * @returns the decoded segments, or null when the key disagrees with the body.
 */
export function decodeRow(key: string, event: ChangeEvent): { at: string; subjectKey: string; kind: string; index: number } | null {
  let decoded = decodeEventKey(key)
  if (decoded === null) {
    const parts = key.split('|')
    if (parts.length !== 4) return null
    const index = Number(parts[3])
    if (!Number.isInteger(index) || index <= 0) return null
    decoded = { at: parts[0] ?? '', subjectKey: parts[1] ?? '', kind: parts[2] ?? '', index }
  }
  if (decoded.at !== event.at || decoded.subjectKey !== event.subject.key || decoded.kind !== event.kind) return null
  return decoded
}

/**
 * Register the read-only snapshot route on the host web server.
 * @param ctx - row context (reads `webServer` when it is mounted).
 * @param provider - the snapshot source the route answers with.
 * @returns a synchronous disposer; registration itself happens on a microtask,
 *   and a disposer called first cancels it.
 */
export function mountP7(ctx: { get?: (key: string) => unknown }, provider?: () => UiSnapshot): () => void {
  let stopped = false
  let disposeRoute: (() => void) | undefined

  const build = () => {
    const webServer = ctx.get?.('webServer') as
      | { register(route: unknown): () => void; port?: number; host?: string }
      | undefined
    if (webServer === undefined || stopped) return
    const source = provider ?? (ctx.get?.('workbenchUiSnapshot') as (() => UiSnapshot) | undefined)
    const resource = async (): Promise<Response> => {
      const body = JSON.stringify(source === undefined ? emptySnapshot() : source())
      if (Buffer.byteLength(body, 'utf8') > SNAPSHOT_MAX_BYTES) {
        // Half of this contract can only be met by refusing: an oversized body
        // is answered with a named 503 instead of a truncated snapshot.
        return new Response(
          JSON.stringify({ error: 'snapshot-too-large', limit: SNAPSHOT_MAX_BYTES, bytes: Buffer.byteLength(body, 'utf8') }),
          { status: 503, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-workbench-route': 'resource' } },
        )
      }
      return new Response(body, {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-workbench-route': 'resource',
        },
      })
    }
    disposeRoute = webServer.register({ kind: 'exact', path: SNAPSHOT_PATH, resource })
  }

  void Promise.resolve()
    .then(() => {
      if (stopped) return
      build()
    })
    .catch((error: unknown) => {
      // A failed registration must be visible to the host log, never silent
      // (and never an unhandled rejection).
      const message = `workbench p7: mountP7 could not register the route (${String(error)})`
      console.error(message)
    })

  return () => {
    stopped = true
    if (disposeRoute !== undefined) {
      disposeRoute()
      disposeRoute = undefined
    }
  }
}

/** A snapshot with every domain missing (the host has not opened one yet). */
export function emptySnapshot(now = new Date()): UiSnapshot {
  return {
    at: now.toISOString(),
    community: { pr: [], issue: [] },
    fleet: { health: [], jobs: [] },
    ledger: [],
    agents: [],
    collab: [],
    events: [],
    missing: ['workbench_snapshot_pr', 'workbench_snapshot_issue', 'workbench_fleet_jobs', 'workbench_fleet_errors', 'workbench_events', 'workbench_fleet_health', 'workbench_fleet_agent_sessions', 'workbench_agent_collab'],
    truncated: false,
  }
}
