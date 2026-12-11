/**
 * `agent-status-ssh` adapter (P9, ADR P9-1).
 *
 * One source is one machine. Every round issues a single whitelisted
 * `probe-exec` (the stdlib probe on stdin), and the three engine sections are
 * projected onto the frozen P5 surfaces:
 *
 * - job = machine x engine (`omo`/`opencode`/`zcode`); several sessions share
 *   one slot whose `lastStatus` is the most severe state of that round
 *   (failed/timeout > running > ok), 详设 §6.1;
 * - run = one observed session state transition, `exitDetail` always carrying
 *   the session short id (first 8 chars), 详设 §6.2;
 * - error = the closed list of 详设 §6.3 (engine error, heartbeat lost,
 *   engine process absent). A failing probe is *not* an error entry: it is
 *   `health.state = 'down'`, which the watch already grades (momus P1-7);
 * - session records = the optional `AgentSessionRecord` list the watch
 *   persists, delivered through the optional `fetchSessions()` method (the
 *   watch finds it with a type guard, 详设 §5.3 / plan S3.4).
 *
 * Nothing here reads a credential, an environment variable or a rollout file:
 * the probe is the only reader, and it is read-only by construction.
 */
import { maskSecrets } from './secret-mask.ts'
import { redact } from '../community/identity.ts'
import type { AgentCollabRecord, AgentCollabWorkerRecord, AgentLedgerRecord, AgentSessionRecord } from '../../../../contracts/records.ts'
import type { ErrorEntry, ErrorSeverity, FleetJob, FleetRun, FleetRunStatus, FleetSource, FleetSourceConfig, SinceCursor } from '../../../../contracts/fleet-source.ts'
import type { SourceHealth } from '../../../../contracts/records.ts'
import type { RunRemote } from './ssh-exec.ts'

/** Per-engine deadline (node-c carries a 1.8GB database; 详设 §5.1). */
export const PROBE_TIMEOUT_MS = 45_000
/** Probe arguments are fixed; the host never composes them from user input. */
export const PROBE_ARGS = ['--engine=all'] as const
/** Probe reports are reused inside one watch round (4 pulls, one ssh spawn). */
export const PROBE_CACHE_MS = 5_000
/** Cursor slot ceiling (48h rolling, 詳設 §5.3). */
export const CURSOR_SLOTS = 200
/** A session unseen this round but older than this is dropped from the cursor. */
export const CURSOR_TTL_MS = 48 * 60 * 60 * 1000

/** One session of the probe report. */
export interface ProbeSession {
  readonly id: string
  readonly title?: string | null
  readonly model?: string | null
  readonly startedAt?: string | null
  readonly lastActivityAt?: string | null
  readonly state?: string
  readonly stopReason?: string | null
  readonly waitingOn?: string | null
  readonly tokensToday?: number | null
}

/** One engine section of the probe report. */
export interface ProbeEngine {
  readonly present?: boolean
  readonly sessions?: readonly ProbeSession[]
  readonly presencePids?: readonly number[]
  readonly runningSince?: number
}

/** One worker entry inside the probe's collab section. */
export interface ProbeCollabWorker {
  readonly taskId?: string | null
  readonly name?: string | null
  readonly category?: string | null
  readonly model?: string | null
  readonly status?: string | null
  readonly depth?: number | null
  readonly startedAt?: string | null
  readonly terminalAt?: string | null
  readonly lastActivityAt?: string | null
}

/** One lead entry inside the probe's collab section. */
export interface ProbeCollabLead {
  /** Written inside the probe's active window (the session is running now). */
  readonly active?: boolean
  readonly sessionId: string
  readonly title?: string | null
  readonly model?: string | null
  readonly state?: string
  readonly cwd?: string | null
  readonly startedAt?: string | null
  readonly lastActivityAt?: string | null
  readonly origin?: string | null
  readonly firstPrompt?: string | null
  /** Newest assistant text in the session (what it just said / did). */
  readonly lastSay?: string | null
  readonly stageText?: string | null
  readonly stageEvidence?: string | null
  readonly digest?: string | null
  /** Newest human text in the session (what it was told). */
  readonly lastUser?: string | null
  readonly waitingOn?: { readonly children?: number; readonly background?: number; readonly human?: number }
  readonly workers?: readonly ProbeCollabWorker[]
}

/** The optional `collab` section of the probe report. */
export interface ProbeCollab {
  readonly present?: boolean
  readonly truncated?: boolean
  readonly leads?: readonly ProbeCollabLead[]
}

/** One execution-discipline stage of the probe's ledger section. */
export interface ProbeLedgerStage {
  readonly id?: string
  readonly label?: string
  readonly status?: string
  readonly rows?: number
  readonly rounds?: number
  readonly findings?: { readonly p0?: number; readonly p1?: number; readonly p2?: number; readonly p3?: number }
  readonly executors?: readonly string[]
  readonly at?: string | null
  readonly spentSec?: number | null
  readonly evidence?: string | null
  readonly ownerGo?: boolean
  readonly urls?: readonly string[]
}

/** One 主控台账 batch of the probe's ledger section. */
export interface ProbeLedgerBatch {
  readonly batch?: string
  readonly file?: string
  readonly current?: string
  readonly updatedAt?: string
  readonly ageHours?: number | null
  readonly rows?: number
  readonly stages?: readonly ProbeLedgerStage[]
  readonly revise?: readonly { readonly at?: string | null; readonly text?: string; readonly status?: string }[]
  readonly prs?: readonly { readonly number?: number; readonly url?: string | null }[]
  /** No 主控台账 on that machine: the batch is read off its report files. */
  readonly inferred?: boolean
  readonly evidence?: readonly string[]
}

/** The optional `ledger` section of the probe report (作战全景图). */
export interface ProbeLedger {
  readonly present?: boolean
  readonly batches?: readonly ProbeLedgerBatch[]
}

/** The single JSON object the probe prints. */
export interface ProbeReport {
  readonly schema?: number
  readonly machine?: string
  readonly generatedAt?: string
  readonly engines?: Record<string, ProbeEngine | undefined>
  readonly collab?: ProbeCollab
  readonly ledger?: ProbeLedger
  readonly processScan?: readonly { readonly pid: number; readonly exe: string }[]
  readonly truncated?: boolean
}

/** Engines the adapter knows (order fixes the job iteration). */
export const AGENT_ENGINES = ['omo', 'opencode', 'zcode'] as const
export type AgentEngine = (typeof AGENT_ENGINES)[number]

/** Options of the adapter (everything injectable so tests replay fixtures). */
export interface AgentStatusOptions {
  readonly config: FleetSourceConfig
  readonly run: RunRemote
  /** The probe body fed on stdin (assets/agent_status_probe.py in production). */
  readonly probeScript: string
  /** Machine label fallback when the probe does not report one. */
  readonly machine?: string
  readonly now?: () => Date
  readonly log?: (line: string) => void
  /** Secret literals added to the host mask pass. */
  readonly secrets?: readonly string[]
}

/** Cursor payload: per-session state plus the flag set already reported. */
interface AgentCursor {
  readonly sessions?: Record<string, { engine: string; state: FleetRunStatus; updatedAt: string }>
  readonly since?: string
  readonly flagged?: Record<string, string>
  readonly overflow?: number
}

/** Storage key of one session row (`<sourceId>:<engine>:<sessionId>`, `/` -> `_`). */
export function agentSessionKey(sourceId: string, engine: string, sessionId: string): string {
  return `${sourceId}:${engine}:${sessionId.replace(/\//g, '_')}`
}

/** Parse the probe body defensively; null means "the probe did not answer". */
export function parseProbeReport(text: string): ProbeReport | null {
  const body = text.trim()
  if (body === '' || !body.startsWith('{')) return null
  try {
    const parsed: unknown = JSON.parse(body)
    if (typeof parsed !== 'object' || parsed === null) return null
    const report = parsed as ProbeReport
    if (typeof report.engines !== 'object' || report.engines === null) return null
    return report
  } catch {
    return null
  }
}

/** Probe state word -> the frozen run status (unknown words degrade to `ok`). */
export function runStatusOf(session: ProbeSession): FleetRunStatus {
  const state = session.state
  if (state === 'timeout') return 'timeout'
  if (state === 'failed') return 'failed'
  if (state === 'running' || state === 'waiting') return 'running'
  return 'ok'
}

/** UI state word of one session (four badges plus `unknown`). */
export function uiStateOf(session: ProbeSession): AgentSessionRecord['state'] {
  const run = runStatusOf(session)
  if (run === 'failed') return 'failed'
  if (run === 'timeout') return 'running'
  if (session.state === 'waiting') return 'waiting'
  if (run === 'running') return 'running'
  return session.lastActivityAt === null || session.lastActivityAt === undefined ? 'unknown' : 'idle'
}

/** Severity rank used to merge several sessions into one job slot (詳設 §6.1). */
function rankOf(status: FleetRunStatus | null): number {
  if (status === null) return 0
  if (status === 'failed' || status === 'timeout') return 3
  if (status === 'running') return 2
  return 1
}

/** Short id used in every `exitDetail` (first 8 characters). */
export function shortId(sessionId: string): string {
  return sessionId.slice(0, 8)
}

/** Human detail of one run, always carrying the short session id. */
export function exitDetailOf(engine: string, session: ProbeSession): string {
  const short = shortId(session.id)
  if (session.state === 'timeout') return `heartbeat lost (${short})`
  if (session.state === 'failed') return `engine error (${short})${session.stopReason === null || session.stopReason === undefined ? '' : ` (${session.stopReason})`}`
  if (session.state === 'waiting') return `waiting user (${session.waitingOn ?? session.stopReason ?? 'stop'}) (${short})`
  if (session.state === 'running') return `active (${short})`
  return `idle (${short})`
}

/** One decoded cursor, defensive against a corrupt token. */
export function decodeCursor(cursor: SinceCursor | null): AgentCursor {
  if (cursor === null) return {}
  try {
    const parsed: unknown = JSON.parse(cursor.token)
    return typeof parsed === 'object' && parsed !== null ? (parsed as AgentCursor) : {}
  } catch {
    return {}
  }
}

/** Trim the cursor to {@link CURSOR_SLOTS}, dropping terminal slots first. */
export function boundCursor(slots: AgentCursor['sessions'] = {}, overflow = 0): AgentCursor['sessions'] {
  const entries = Object.entries(slots)
  if (entries.length <= CURSOR_SLOTS) return slots
  const sorted = [...entries].sort((left, right) => {
    const leftTerminal = left[1].state === 'ok' ? 0 : 1
    const rightTerminal = right[1].state === 'ok' ? 0 : 1
    if (leftTerminal !== rightTerminal) return leftTerminal - rightTerminal
    return left[1].updatedAt.localeCompare(right[1].updatedAt)
  })
  const kept = sorted.slice(entries.length - CURSOR_SLOTS)
  void overflow
  return Object.fromEntries(kept)
}

/** Error entry of one session, or null when it is not on the closed list. */
export function errorOfSession(sourceId: string, engine: string, machine: string, session: ProbeSession): ErrorEntry | null {
  const occurredAt = session.lastActivityAt ?? new Date(0).toISOString()
  if (session.state === 'timeout') {
    return {
      sourceId,
      occurredAt,
      severity: 'critical' satisfies ErrorSeverity,
      message: `agent heartbeat lost on ${machine}/${engine}`,
      raw: `${machine}:${engine}:heartbeat`,
    }
  }
  if (session.state === 'failed') {
    return {
      sourceId,
      occurredAt,
      severity: 'error',
      message: `${engine} session error (${shortId(session.id)})${session.stopReason === null || session.stopReason === undefined ? '' : `: ${session.stopReason}`}`,
      raw: `${machine}:${engine}:session:${shortId(session.id)}`,
    }
  }
  return null
}

/**
 * The adapter: one probe call per round, three engine projections.
 */
export class AgentStatusSshAdapter implements FleetSource {
  readonly id: string
  readonly kind = 'agent-status-ssh' as const
  private readonly options: AgentStatusOptions
  private readonly machine: string
  private cache: { at: number; report: ProbeReport | null; code: number; latencyMs: number } | undefined
  private pending: Promise<{ report: ProbeReport | null; code: number; latencyMs: number }> | undefined

  constructor(options: AgentStatusOptions) {
    this.options = options
    this.id = options.config.id
    this.machine = options.machine ?? options.config.label ?? options.config.id
  }

  private now(): Date {
    return (this.options.now ?? (() => new Date()))()
  }

  private log(line: string): void {
    this.options.log?.(line)
  }

  private mask(text: string): string {
    return maskSecrets(redact(text, this.options.secrets ?? []))
  }

  /** One probe per cache window; a refused/timed-out probe is a `null` report. */
  private async probe(signal?: AbortSignal): Promise<{ report: ProbeReport | null; code: number; latencyMs: number }> {
    const at = this.now().getTime()
    if (this.cache !== undefined && at - this.cache.at < PROBE_CACHE_MS) return this.cache
    // Four pulls can be fanned out by a caller; they must share one ssh spawn.
    if (this.pending !== undefined) return this.pending
    this.pending = this.probeOnce(signal).finally(() => {
      this.pending = undefined
    })
    return this.pending
  }

  private async probeOnce(signal?: AbortSignal): Promise<{ report: ProbeReport | null; code: number; latencyMs: number }> {
    const started = this.now().getTime()
    let code = 1
    let stdout = ''
    try {
      const result = await this.options.run(
        { kind: 'probe-exec', script: this.options.probeScript, args: PROBE_ARGS, timeoutMs: PROBE_TIMEOUT_MS },
        signal,
      )
      code = result.code
      stdout = result.stdout
    } catch (error: unknown) {
      this.log(`agent-status ${this.id}: probe failed (${error instanceof Error ? error.message : String(error)})`)
    }
    const latencyMs = this.now().getTime() - started
    const report = code === 0 ? parseProbeReport(stdout) : null
    if (code === 0 && report === null) this.log(`agent-status ${this.id}: probe answered an unparseable body (dropped)`)
    this.cache = { at: this.now().getTime(), report, code: code === 0 && report !== null ? 0 : 1, latencyMs }
    return this.cache
  }

  private engineOf(report: ProbeReport, engine: AgentEngine): ProbeEngine {
    const section = report.engines?.[engine] ?? { present: false, sessions: [] }
    // An absent engine never contributes sessions (the probe emits an empty list,
    // but a hand-written fixture may still carry rows; 詳設 §5.2).
    if (section.present !== true) return { ...section, sessions: [] }
    return section
  }

  /** Job per engine; the slot status is the most severe state of the round. */
  /**
   * No cron jobs here: an agent-status source measures *sessions*, and its
   * three engine rows (`omo (node-a)`, `opencode (node-a)`, …) were never jobs — they
   * filled 巡检任务详情 with names that said nothing and a plan column of dashes.
   * Engine health lives in the source-health table instead.
   */
  async listJobs(_signal?: AbortSignal): Promise<FleetJob[]> {
    return []
  }

  async fetchRuns(cursor: SinceCursor | null, signal?: AbortSignal): Promise<{ runs: FleetRun[]; cursor: SinceCursor }> {
    const probe = await this.probe(signal)
    if (probe.report === null) {
      return { runs: [], cursor: { token: cursor?.token ?? JSON.stringify({ sessions: {} }) } }
    }
    const report = probe.report
    const previous = decodeCursor(cursor)
    const nowIso = this.now().toISOString()
    const runs: FleetRun[] = []
    const slots: NonNullable<AgentCursor['sessions']> = {}
    let overflow = previous.overflow ?? 0
    const seen = new Set<string>()
    for (const engine of AGENT_ENGINES) {
      const section = this.engineOf(report, engine)
      for (const session of section.sessions ?? []) {
        const key = `${engine}:${session.id}`
        seen.add(key)
        const status = runStatusOf(session)
        const before = previous.sessions?.[key]?.state
        if (before === undefined) {
          if (status === 'failed' || status === 'timeout') {
            const run: FleetRun = { jobId: engine, startedAt: session.lastActivityAt ?? nowIso, status, exitDetail: this.mask(exitDetailOf(engine, session)) }
            runs.push(run)
          }
        } else if (before !== status) {
          runs.push({ jobId: engine, startedAt: session.lastActivityAt ?? nowIso, status, exitDetail: this.mask(exitDetailOf(engine, session)) })
        }
        slots[key] = { engine, state: status, updatedAt: session.lastActivityAt ?? nowIso }
      }
    }
    // Sessions that left the snapshot: a terminal `ok` run named `session closed`
    // (詳設 §5.3 rule 2), then the slot is gone.
    for (const [key, slot] of Object.entries(previous.sessions ?? {})) {
      if (seen.has(key)) continue
      runs.push({ jobId: slot.engine, startedAt: nowIso, finishedAt: nowIso, status: 'ok', exitDetail: this.mask(`session closed (${shortId(key.split(':').slice(1).join(':') || key)})`) })
    }
    const bounded = boundCursor(slots) ?? {}
    if (Object.keys(slots).length > CURSOR_SLOTS) overflow += Object.keys(slots).length - CURSOR_SLOTS
    const next: AgentCursor = { sessions: bounded, since: nowIso, flagged: previous.flagged ?? {}, overflow }
    void CURSOR_TTL_MS
    return { runs, cursor: { token: JSON.stringify(next) } }
  }

  /** The closed error list of 詳設 §6.3, deduplicated by the cursor's flag set. */
  async fetchErrorEntries(cursor: SinceCursor | null, signal?: AbortSignal): Promise<{ entries: ErrorEntry[]; cursor: SinceCursor }> {
    const probe = await this.probe(signal)
    if (probe.report === null) {
      return { entries: [], cursor: { token: cursor?.token ?? JSON.stringify({ sessions: {} }) } }
    }
    const report = probe.report
    const previous = decodeCursor(cursor)
    const flagged: Record<string, string> = {}
    const entries: ErrorEntry[] = []
    const scan = report.processScan ?? []
    for (const engine of AGENT_ENGINES) {
      const section = this.engineOf(report, engine)
      const sessions = section.sessions ?? []
      for (const session of sessions) {
        const entry = errorOfSession(this.id, engine, report.machine ?? this.machine, session)
        if (entry === null) continue
        const key = `${engine}:${session.id}:${entry.raw.endsWith(':heartbeat') ? 'heartbeat' : 'session'}`
        flagged[key] = entry.severity
        const wasFlagged = previous.flagged?.[key]
        if (wasFlagged !== undefined) continue
        entries.push({ ...entry, message: this.mask(entry.message) })
      }
      // Engine process absent: the engine claims activity but no process matches
      // its exe basename (`engine-process-absent`, 詳設 §6.3/6.4).
      const claimsActivity = sessions.some((session) => runStatusOf(session) === 'running')
      if (section.present === true && claimsActivity && scan.length > 0 && !engineProcessPresent(scan, engine)) {
        const key = `${engine}:process`
        flagged[key] = 'critical'
        if (previous.flagged?.[key] === undefined) {
          entries.push({
            sourceId: this.id,
            occurredAt: this.now().toISOString(),
            severity: 'critical',
            message: this.mask(`agent process absent on ${report.machine ?? this.machine}/${engine}`),
            raw: `${report.machine ?? this.machine}:${engine}:process`,
          })
        }
      }
    }
    return { entries, cursor: { token: JSON.stringify({ sessions: previous.sessions ?? {}, since: previous.since ?? '', flagged, overflow: previous.overflow ?? 0 }) } }
  }

  /** Session records the watch persists into `workbench_fleet_agent_sessions`. */
  async fetchSessions(signal?: AbortSignal): Promise<AgentSessionRecord[]> {
    const probe = await this.probe(signal)
    if (probe.report === null) return []
    const report = probe.report
    const machine = report.machine ?? this.machine
    const records: AgentSessionRecord[] = []
    for (const engine of AGENT_ENGINES) {
      const section = this.engineOf(report, engine)
      for (const session of section.sessions ?? []) {
        records.push({
          sourceId: this.id,
          machine,
          engine,
          sessionId: session.id,
          state: uiStateOf(session),
          title: session.title === null || session.title === undefined ? null : this.mask(session.title),
          model: session.model === null || session.model === undefined ? null : this.mask(session.model),
          lastActivityAt: session.lastActivityAt ?? this.now().toISOString(),
          heartbeatAt: session.state === 'running' ? session.lastActivityAt ?? null : null,
          tokensToday: session.tokensToday ?? null,
          waitingOn: session.waitingOn ?? null,
        })
      }
    }
    return records
  }

  /**
   * Collab graph rows the watch persists into `workbench_agent_collab` (one row
   * per lead; a lead without workers still emits one row; a collab-less probe
   * emits zero rows, never a thrown round).
   */
  async fetchCollab(signal?: AbortSignal): Promise<AgentCollabRecord[]> {
    const probe = await this.probe(signal)
    if (probe.report === null) return []
    const report = probe.report
    const collab = report.collab
    if (collab === undefined || collab.present !== true) return []
    const machine = report.machine ?? this.machine
    const truncated = collab.truncated === true
    const records: AgentCollabRecord[] = []
    for (const lead of collab.leads ?? []) {
      if (typeof lead.sessionId !== 'string' || lead.sessionId === '') continue
      const leadId = lead.sessionId.replace(/[^a-zA-Z0-9_.:-]/g, '_')
      const workers: AgentCollabWorkerRecord[] = (lead.workers ?? []).map((worker) => ({
        taskId: worker.taskId ?? null,
        name: worker.name === null || worker.name === undefined ? null : this.mask(worker.name),
        category: worker.category ?? null,
        model: worker.model === null || worker.model === undefined ? null : this.mask(worker.model),
        status: worker.status ?? null,
        depth: typeof worker.depth === 'number' ? worker.depth : null,
        startedAt: worker.startedAt ?? null,
        terminalAt: worker.terminalAt ?? null,
        lastActivityAt: worker.lastActivityAt ?? null,
      }))
      records.push({
        sourceId: this.id,
        machine,
        leadId,
        leadTitle: lead.title === null || lead.title === undefined ? null : this.mask(lead.title),
        leadModel: lead.model === null || lead.model === undefined ? null : this.mask(lead.model),
        leadState: typeof lead.state === 'string' && lead.state !== '' ? lead.state : 'unknown',
        leadCwd: lead.cwd === null || lead.cwd === undefined ? null : this.mask(lead.cwd),
        leadStartedAt: lead.startedAt ?? null,
        leadOrigin: lead.origin ?? null,
        leadFirstPrompt: lead.firstPrompt === null || lead.firstPrompt === undefined ? null : this.mask(lead.firstPrompt),
        leadLastSay: lead.lastSay === null || lead.lastSay === undefined ? null : this.mask(lead.lastSay),
        leadStageText: lead.stageText === null || lead.stageText === undefined ? null : this.mask(lead.stageText),
        leadStageEvidence: lead.stageEvidence === null || lead.stageEvidence === undefined ? null : lead.stageEvidence,
        leadDigest: lead.digest === null || lead.digest === undefined ? null : lead.digest,
        leadLastUser: lead.lastUser === null || lead.lastUser === undefined ? null : this.mask(lead.lastUser),
        leadLastActivityAt: lead.lastActivityAt ?? null,
        leadActive: lead.active === true,
        waitingChildren: lead.waitingOn?.children ?? null,
        waitingBackground: lead.waitingOn?.background ?? null,
        waitingHuman: lead.waitingOn?.human ?? null,
        workers,
        truncated,
      })
    }
    return records
  }

  /**
   * Campaign ledgers (作战全景图): the 主控台账 rows of the machine, one record
   * per batch. A probe without the section emits zero rows, never a throw.
   */
  async fetchLedger(signal?: AbortSignal): Promise<AgentLedgerRecord[]> {
    const probe = await this.probe(signal)
    if (probe.report === null) return []
    const report = probe.report
    const ledger = report.ledger
    if (ledger === undefined || ledger.present !== true) return []
    const machine = report.machine ?? this.machine
    const records: AgentLedgerRecord[] = []
    for (const batch of ledger.batches ?? []) {
      if (typeof batch.batch !== 'string' || batch.batch === '') continue
      const stages = (batch.stages ?? []).map((stage) => ({
        id: typeof stage.id === 'string' && stage.id !== '' ? stage.id : 'unknown',
        label: typeof stage.label === 'string' ? stage.label : '',
        status: (['done', 'running', 'rejected', 'stopped', 'unknown', 'pending'].includes(String(stage.status))
          ? String(stage.status)
          : 'unknown') as AgentLedgerRecord['stages'][number]['status'],
        rows: typeof stage.rows === 'number' ? stage.rows : 0,
        p0: stage.findings?.p0 ?? 0,
        p1: stage.findings?.p1 ?? 0,
        p2: stage.findings?.p2 ?? 0,
        p3: stage.findings?.p3 ?? 0,
        executors: (stage.executors ?? []).filter((name): name is string => typeof name === 'string'),
        rounds: typeof stage.rounds === 'number' ? stage.rounds : 0,
        at: stage.at ?? null,
        spentSec: typeof stage.spentSec === 'number' ? stage.spentSec : null,
        evidence: stage.evidence === null || stage.evidence === undefined ? null : this.mask(stage.evidence),
        ownerGo: stage.ownerGo === true,
        urls: (stage.urls ?? []).filter((url): url is string => typeof url === 'string'),
      }))
      // A ledger batch always has stages; an inferred one deliberately has none
      // (the machine kept no 台账, so there is no stage to claim).
      if (stages.length === 0 && batch.inferred !== true) continue
      records.push({
        sourceId: this.id,
        machine,
        batch: batch.batch,
        file: batch.file ?? batch.batch,
        current: typeof batch.current === 'string' && batch.current !== '' ? batch.current : (stages[0]?.id ?? 'plan'),
        updatedAt: batch.updatedAt ?? this.now().toISOString(),
        ageHours: typeof batch.ageHours === 'number' ? batch.ageHours : null,
        rows: typeof batch.rows === 'number' ? batch.rows : 0,
        stages,
        revise: (batch.revise ?? []).map((entry) => ({
          at: entry.at ?? null,
          text: this.mask(entry.text ?? ''),
          status: entry.status ?? 'unknown',
        })),
        prs: (batch.prs ?? [])
          .filter((entry) => typeof entry.number === 'number')
          .map((entry) => ({ number: entry.number as number, url: entry.url ?? null })),
        ...(batch.inferred === true
          ? {
            inferred: true,
            evidence: (batch.evidence ?? []).filter((line): line is string => typeof line === 'string').map((line) => this.mask(line)),
          }
          : {}),
      })
    }
    return records
  }

  /** Probe reachability only: a failed probe is `down`, never a thrown round. */
  async health(signal?: AbortSignal): Promise<SourceHealth> {
    const probe = await this.probe(signal)
    const checkedAt = this.now().toISOString()
    if (probe.report === null) {
      return { sourceId: this.id, state: 'down', latencyMs: probe.latencyMs, checkedAt, consecutiveFailures: 1, message: `probe rc=${String(probe.code)} (no JSON report)` }
    }
    const absent = AGENT_ENGINES.filter((engine) => this.engineOf(probe.report as ProbeReport, engine).present !== true)
    if (absent.length === AGENT_ENGINES.length) {
      return { sourceId: this.id, state: 'down', latencyMs: probe.latencyMs, checkedAt, consecutiveFailures: 1, message: 'probe reachable but no engine data source is present' }
    }
    return { sourceId: this.id, state: 'up', latencyMs: probe.latencyMs, checkedAt, consecutiveFailures: 0, message: absent.length === 0 ? null : `absent: ${absent.join(',')}` }
  }
}

/** Engine -> exe basename match table (詳設 §6.4). `zcode-cli`/`zcode.real` belong to zcode. */
export function engineProcessPresent(scan: readonly { readonly exe: string }[], engine: AgentEngine): boolean {
  const names: Record<AgentEngine, readonly string[]> = { opencode: ['opencode'], zcode: ['zcode', 'zcode-cli', 'zcode.real'], omo: ['omo'] }
  return scan.some((entry) => names[engine].some((name) => entry.exe === name || entry.exe.startsWith(`${name}-`) || entry.exe.startsWith(`${name}.`)))
}
