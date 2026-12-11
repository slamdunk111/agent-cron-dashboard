/**
 * Generated copy of the record contracts (P7b D7).
 *
 * GENERATED COPY: the source of truth is `contracts/records.ts` in the release
 * repository. `pnpm sync:contracts` strips the two imports and inlines the
 * referenced types, so this copy has zero imports. Do not edit.
 */
/** Inlined stand-in of `contracts/events.ts` `ChangeEvent` (D7: no imports). */
export type ChangeEvent = {
  readonly at: string
  readonly kind: string
  readonly level: 'high' | 'medium'
  readonly summary: string
  readonly subject: {
    readonly scope: 'community' | 'fleet'
    readonly key: string
    readonly label: string
    readonly sourceId?: string
  }
  readonly evidence: readonly { readonly field: string; readonly before: unknown; readonly after: unknown }[]
}

/** Inlined stand-in of `contracts/fleet-source.ts` `FleetRunStatus` (D7: no imports). */
export type FleetRunStatus = 'ok' | 'failed' | 'timeout' | 'running'

/**
 * Record contracts (P0 freeze).
 *
 * Stored record shapes shared by every plan that reads `workbench.*` storage
 * domains. `SnapshotStore` writes them, the tools (P4/P6) and the UI (P7)
 * read them, so the shape is frozen here rather than per consumer.
 */

/** Community platform a snapshot belongs to. */
export type Platform = 'github' | 'gitcode'

/** Which kind of community item a snapshot describes. */
export type CommunityKind = 'pr' | 'issue'

/** Snapshot of one pull/merge request, stored at `workbench.snapshot.pr` key `<platform>/<owner>/<repo>/<number>`. */
export interface PrSnapshot {
  readonly platform: Platform
  readonly owner: string
  readonly repo: string
  readonly number: number
  readonly title: string
  readonly state: 'open' | 'closed' | 'merged'
  readonly draft: boolean
  readonly mergeability: 'mergeable' | 'conflicting' | 'unknown'
  readonly reviewDecision: 'approved' | 'changes-requested' | 'review-required' | 'none'
  readonly checksRollup: 'none' | 'pending' | 'success' | 'failure'
  /** What a private CI read (build no. and result), when one is configured. */
  readonly checksDetail?: string
  /**
   * Reviewers the merge gate still waits on (GitCode `approval_reviewers`,
   * GitHub review authors). Optional: rows collected before P10 lack it.
   */
  readonly reviewers?: readonly string[]
  /** Comments the host reports on the change request. */
  readonly commentCount?: number
  readonly headSha: string
  /** ISO 8601 of the host's last update. */
  readonly updatedAt: string
  /** ISO 8601 of the first observation by this plugin (seeding does not notify on it). */
  readonly firstSeenAt: string
  /** ISO 8601 of the last observation. */
  readonly lastSeenAt: string
  /** Ring buffer (max 50, newest last) of graded events. */
  readonly events: readonly ChangeEvent[]
}

/** Snapshot of one issue, stored at `workbench.snapshot.issue` key `<platform>/<owner>/<repo>/<number>`. */
export interface IssueSnapshot {
  readonly platform: Platform
  readonly owner: string
  readonly repo: string
  readonly number: number
  readonly title: string
  readonly state: 'open' | 'closed'
  readonly labels: readonly string[]
  readonly assignees: readonly string[]
  /** Comment count reported by the host. */
  readonly comments: number
  /** ISO 8601 of the host's last update. */
  readonly updatedAt: string
  /** Login of the last commenter, or null when unknown. */
  readonly lastCommentBy: string | null
  /** ISO 8601 of the last comment, or null when unknown. */
  readonly lastCommentAt: string | null
  readonly firstSeenAt: string
  readonly lastSeenAt: string
  readonly events: readonly ChangeEvent[]
}

/** Job definition plus its most recent run, stored at `workbench.fleet.jobs` key `<sourceId>/<jobId>`. */
export interface FleetJobRecord {
  readonly sourceId: string
  readonly jobId: string
  readonly name: string
  readonly schedule: string | null
  readonly script: string | null
  readonly lastRunAt: string | null
  readonly lastStatus: FleetRunStatus | null
  /** Consecutive `ok` runs since the last non-ok run; drives the verify rule of P6. */
  readonly greenStreak: number
  /** What the job does, in words (prompt head or script name). */
  readonly description?: string | null
  /** Newest-first outcome of the last runs, at most 10 (newest first). */
  readonly recentRuns?: readonly { readonly at: string; readonly status: FleetRunStatus }[]
  /** ISO 8601 of the last collection. */
  readonly collectedAt: string
}

/** Health report of one fleet source; also persisted inside `workbench.events`. */
export interface SourceHealth {
  readonly sourceId: string
  /** `up`: reachable; `down`: unreachable/unauthorised; `degraded`: reachable with partial failures; `disabled`: turned off in configuration. */
  readonly state: 'up' | 'down' | 'degraded' | 'disabled'
  /** Round-trip latency of the last probe in milliseconds, or null when not measured. */
  readonly latencyMs: number | null
  /** ISO 8601 of the probe. */
  readonly checkedAt: string
  /** Human readable cause when not `up`. */
  readonly message: string | null
  /** Consecutive failure count (drives exponential backoff). */
  readonly consecutiveFailures: number
}

/** Lifecycle state of an {@link IssueRecord} (design §5.4). */
export type IssueRecordState =
  | 'open'
  | 'analyzed'
  | 'fix-applied'
  | 'verified-resolved'
  | 'closed-wontfix'
  | 'reopened'

/** Status of the LLM analysis attached to a record. */
export type AnalysisState = 'pending' | 'running' | 'done' | 'failed'

/** LLM analysis output; the JSON Schema is frozen in `config.schema.json` `$defs.analysis`. */
export interface IssueAnalysis {
  readonly state: AnalysisState
  /** Root-cause hypothesis, human readable; null while pending. */
  readonly rootCauseHypothesis: string | null
  /** Impact statement, null while pending. */
  readonly impact: string | null
  /** Ordered remediation steps; empty while pending. */
  readonly suggestedFix: readonly string[]
  /** Model confidence in [0, 1]; null while pending. */
  readonly confidence: number | null
  /** Information the model needs to decide; empty when nothing is missing. */
  readonly needMoreInfo: readonly string[]
  /** ISO 8601 of the analysis completion, or null while pending. */
  readonly analyzedAt: string | null
  /** Model identifier that produced the analysis, or null. */
  readonly model: string | null
}

/** One element of the resolution timeline. */
export interface ResolutionStep {
  /** `fix-applied`: repair registered; `green`: verification run; `reopened`: recurrence; `wontfix`: dismissed. */
  readonly kind: 'fix-applied' | 'green' | 'reopened' | 'wontfix'
  /** ISO 8601 of the step. */
  readonly at: string
  /** Who/what recorded it: `ui`, `tool`, `scheduler`. */
  readonly by: string
  /** Free-form note (repair description, run id). */
  readonly note: string | null
}

/** One error sample (truncated, masked) kept in the record ring. */
export interface ErrorSample {
  readonly occurredAt: string
  readonly severity: string
  readonly message: string
}

/** Error record (issue ledger entry) stored at `workbench.fleet.errors` key `<recordId>`. */
export interface IssueRecord {
  readonly recordId: string
  /** Fingerprint signature; mirrored into `workbench.fingerprints`. */
  readonly signature: string
  readonly sourceId: string
  readonly jobId: string | null
  readonly state: IssueRecordState
  readonly severity: string
  /** Total occurrences observed. */
  readonly count: number
  /** ISO 8601 of the first occurrence. */
  readonly firstSeen: string
  /** ISO 8601 of the last occurrence. */
  readonly lastSeen: string
  /** Ring of the most recent samples (max 5). */
  readonly samples: readonly ErrorSample[]
  readonly analysis: IssueAnalysis
  readonly resolution: readonly ResolutionStep[]
  /** ISO 8601 when the record reached `verified-resolved`, or null. */
  readonly verifiedAt: string | null
}

/** Fingerprint index entry stored at `workbench.fingerprints` key `<signature>`. */
export interface FingerprintRecord {
  readonly signature: string
  readonly recordId: string
  readonly count: number
  /** ISO 8601 of the last occurrence. */
  readonly lastSeen: string
}

/** Incremental cursor stored at `workbench.cursors` key `<sourceId>:<stream>`. */
export interface CursorRecord {
  /** Adapter-defined token (`id` for sqlite, byte offset for logs, ETag for HTTP). */
  readonly token: string
  /** ISO 8601 of the last successful advance. */
  readonly updatedAt: string
}

/**
 * One coding-agent session observation (P9, ADR P9-1 #4), stored at
 * `workbench_fleet_agent_sessions` key `<sourceId>:<engine>:<sessionId>`.
 *
 * Every field is a local literal or an already-inlined type: `records-types.ts`
 * is generated by stripping imports, so this contract must not reference a
 * cross-file type that the generator cannot inline (S8.2).
 */
export interface AgentSessionRecord {
  /** Fleet source id (`FleetSourceConfig.id`), e.g. `agent-node-a`. */
  readonly sourceId: string
  /** Machine label the probe ran on (`machine` of the probe report). */
  readonly machine: string
  /** Engine the session belongs to; one job slot per engine and machine. */
  readonly engine: 'omo' | 'opencode' | 'zcode'
  /** Engine-local session id (the probe's `id`). */
  readonly sessionId: string
  /** Four-state UI badge: active, waiting for GO, heartbeat lost, idle. */
  readonly state: 'running' | 'waiting' | 'idle' | 'failed' | 'unknown'
  /** Session title, masked host-side before it reaches storage; null when unknown. */
  readonly title: string | null
  /** Last model the engine reported for the session, or null when undiscoverable. */
  readonly model: string | null
  /** ISO 8601 of the last observed activity. */
  readonly lastActivityAt: string
  /** ISO 8601 of the last heartbeat, or null when the engine exposes none. */
  readonly heartbeatAt: string | null
  /** Tokens consumed today (engine-specific window, see ADR P9-1 #4), or null. */
  readonly tokensToday: number | null
  /** What a waiting session waits on (`waiting user`, `stopReason=stop`), or null. */
  readonly waitingOn: string | null
}

/** One worker (task child) under a lead session (collab graph, 2026-12-08). */
export interface AgentCollabWorkerRecord {
  /** The task store id (`st_…`). */
  readonly taskId: string | null
  /** Worker name the lead gave the task, or null. */
  readonly name: string | null
  /** Dispatch category (`quick`, `deep-low`, …), or null. */
  readonly category: string | null
  /** Model the worker ran on, or null. */
  readonly model: string | null
  /** Task-store status (`running`, `completed`, `error`, …). */
  readonly status: string | null
  /** Depth in the spawn tree (1 = direct child). */
  readonly depth: number | null
  /** ISO 8601 of the first observation, or null. */
  readonly startedAt: string | null
  /** ISO 8601 of the terminal transition, or null. */
  readonly terminalAt: string | null
  /** ISO 8601 of the last store update, or null. */
  readonly lastActivityAt: string | null
}

/** One lead session and its workers (collab graph row; a lead without workers still emits one row). */
export interface AgentCollabRecord {
  /** Fleet source id (`FleetSourceConfig.id`). */
  readonly sourceId: string
  /** Machine label the probe ran on. */
  readonly machine: string
  /** The lead session id (`__orphan__` when no visible lead owns the worker). */
  readonly leadId: string
  /** Lead title, masked, or null. */
  readonly leadTitle: string | null
  /** Lead model, or null. */
  readonly leadModel: string | null
  /** Lead lifecycle state (`running`, `idle`, `held`, …). */
  readonly leadState: string
  /** Lead cwd, or null. */
  readonly leadCwd: string | null
  /** ISO 8601 of the session's first record (when it was started), or null. */
  readonly leadStartedAt?: string | null
  /** How the session was opened (`interactive`, `task`, `hook`, …), or null. */
  readonly leadOrigin?: string | null
  /** Clipped copy of the session's first human prompt (who started it, why), or null. */
  readonly leadFirstPrompt?: string | null
  /** Newest assistant text in the session (what it just said / did). */
  readonly leadLastSay?: string | null
  readonly leadStageText?: string | null
  readonly leadStageEvidence?: string | null
  readonly leadDigest?: string | null
  /** Newest human text in the session. */
  readonly leadLastUser?: string | null
  /** ISO 8601 of the lead's last observed activity, or null. */
  readonly leadLastActivityAt: string | null
  /** The session file was written inside the probe's active window (running now). */
  readonly leadActive?: boolean | null
  /** Waiting-on counts from the latest lifecycle, or null when unknown. */
  readonly waitingChildren: number | null
  readonly waitingBackground: number | null
  readonly waitingHuman: number | null
  /** The workers under this lead (empty for a childless lead). */
  readonly workers: readonly AgentCollabWorkerRecord[]
  /** The probe hit a cap this round (named truncation, B2 carry-over). */
  readonly truncated: boolean
}

/** One step of the owner's execution discipline, as the 主控台账 spells it. */
export interface AgentLedgerStageRecord {
  /** `plan` | `dual` | `review` | `implement` | `report` | `pr`. */
  readonly id: string
  readonly label: string
  /** The verdict of the stage's **last** ledger row (the ledger is chronological). */
  readonly status: 'done' | 'running' | 'rejected' | 'stopped' | 'unknown' | 'pending'
  /** Ledger rows that land in this stage. */
  readonly rows: number
  /** Rounds the ledger spelled out for the stage (highest "R<n>", 1 when unnumbered). */
  readonly rounds: number
  /** Issue counters the ledger spelled out for this stage (0 when it named none). */
  readonly p0: number
  readonly p1: number
  readonly p2: number
  readonly p3: number
  /** Who ran it (`doubao CLI`, `claude CLI`, `看门狗`, …); empty when unnamed. */
  readonly executors: readonly string[]
  /** The first timestamp cell of the stage, verbatim from the ledger. */
  readonly at: string | null
  readonly spentSec: number | null
  /** The last row's text, clipped: the evidence, never a rewrite of it. */
  readonly evidence: string | null
  /** A GO that came with the owner's word attached (a self-cut GO reads false). */
  readonly ownerGo: boolean
  readonly urls: readonly string[]
}

/** One batch of the OMO 主控台账: the campaign view (作战全景图, 2026-12-09). */
export interface AgentLedgerRecord {
  readonly sourceId: string
  readonly machine: string
  readonly batch: string
  readonly file: string
  /** The step the batch is on now, projected from the ledger's own rows. */
  readonly current: string
  readonly updatedAt: string
  readonly ageHours: number | null
  readonly rows: number
  readonly stages: readonly AgentLedgerStageRecord[]
  readonly revise: readonly { readonly at: string | null; readonly text: string; readonly status: string }[]
  readonly prs: readonly { readonly number: number; readonly url: string | null }[]
  /** True when the machine kept no 主控台账 and this batch is read off its report files. */
  readonly inferred?: boolean
  /** The files that reading came from, `MM-DD HH:MM｜name`, newest first. */
  readonly evidence?: readonly string[]
}
