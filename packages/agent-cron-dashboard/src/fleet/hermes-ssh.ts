/**
 * Hermes SSH adapter (P5, probes/hermes.md).
 *
 * The NAS hermes gateway keeps job definitions in `cron/jobs.json` (not in a
 * SQLite table), its run ledger in `cron_run_events` (the `status` column is
 * always NULL, so outcomes come from the event-type pairing) and its metrics in
 * `cron_run_metrics` (three counters, no auto-increment id, so a full snapshot).
 * Every read goes through {@link RunRemote}, which enforces the read-only
 * whitelist before an ssh process exists.
 */
import type { ErrorEntry, ErrorSeverity, FleetJob, FleetRun, FleetRunStatus, SinceCursor } from '../../../../contracts/fleet-source.ts'
import type { SourceHealth } from '../../../../contracts/records.ts'
import type { FleetSource } from '../../../../contracts/fleet-source.ts'
import type { FleetSourceConfig } from '../../../../contracts/fleet-source.ts'
import { redact } from '../community/identity.ts'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { RunRemote, SshTarget } from './ssh-exec.ts'
import { advance, parseLogLines, type FileMark } from './log-tail.ts'

/**
 * Default state paths, resolved against the monitored account's home directory
 * (`~/.hermes/...`). A hermes installed elsewhere — including the root-owned
 * `/root/.hermes` layout of the reference NAS — is expressed by setting
 * `fleet[].ssh.dbPath` / `jobsJson` / `errorsLog` explicitly.
 */
export const HERMES_DEFAULTS = {
  dbPath: join(homedir(), '.hermes', 'state.db'),
  jobsJson: join(homedir(), '.hermes', 'cron', 'jobs.json'),
  errorsLog: join(homedir(), '.hermes', 'logs', 'errors.log'),
} as const

/** Bytes read from the tail of `errors.log` per tick. */
export const HERMES_LOG_WINDOW_BYTES = 262144

/** One parsed `cron_run_events` row (the JSON shape sqlite3 emits). */
export interface HermesRunRow {
  readonly id: number
  readonly job_id: string
  readonly event_type: string
  readonly status: string | null
  readonly detail: string | null
  readonly occurred_at: string
}

/** One `executions` row of the node-b layout (fix plan B: id is a 32-char hex, times are ISO). */
export interface ExecutionRow {
  readonly id: string
  readonly job_id: string
  readonly status: string | null
  readonly detail: string | null
  readonly occurred_at: string
}

/** Rows pulled by one executions-window query (bounded; the JS side filters by instant). */
export const EXECUTIONS_WINDOW_ROWS = 500

/**
 * The window SELECT the executions layout issues (design: fix plan B.3).
 *
 * The comparison happens in JavaScript (`Date.parse` on both sides), never in
 * SQL: the stored instants mix offset forms (`+08:00` vs `Z`), so a lexicographic
 * `>` against the cursor would mis-order equal instants by 8 hours. The window
 * is bounded instead: at the 120 s poll the newest 500 executions span weeks.
 */
export function executionsRunsSql(): string {
  return `SELECT id, job_id, status, error AS detail, COALESCE(finished_at, started_at, claimed_at, scheduled_instant) AS occurred_at FROM executions ORDER BY occurred_at DESC LIMIT ${String(EXECUTIONS_WINDOW_ROWS)}`
}

/** The failed-rows SELECT the executions layout issues for the error stream. */
export function executionsErrorsSql(): string {
  return `SELECT id, job_id, status, error AS detail, COALESCE(finished_at, started_at, claimed_at, scheduled_instant) AS occurred_at FROM executions WHERE status = 'failed' ORDER BY occurred_at DESC LIMIT ${String(EXECUTIONS_WINDOW_ROWS)}`
}

/** Map one executions status word to the contract vocabulary (fix plan B.3). */
export function executionStatusOf(word: string | null): FleetRunStatus {
  if (word === 'completed') return 'ok'
  if (word === 'failed') return 'failed'
  if (word === 'running') return 'running'
  return 'timeout'
}

/** Parse an executions instant; `NaN` when the stored string is not a date. */
function executionInstantOf(value: string): number {
  return Date.parse(value)
}

/**
 * Filter one executions window down to the rows strictly after `sinceMs` and
 * re-order ascending (the query answers newest-first for the LIMIT cut).
 * @throws when a kept row is missing `job_id` or a parseable instant (fix plan
 * risk 5: a schema drift must fail loud, never silently report nothing).
 */
export function executionsAfter(rows: readonly ExecutionRow[], sinceMs: number): ExecutionRow[] {
  const kept = rows.filter((row) => {
    if (typeof row.occurred_at !== 'string' || Number.isNaN(executionInstantOf(row.occurred_at))) {
      throw new Error(`executions layout: row ${String(row.id)} has no parseable occurred_at (expected COALESCE(finished_at, started_at, claimed_at, scheduled_instant)); the hermes schema drifted`)
    }
    if (typeof row.job_id !== 'string' || row.job_id === '') {
      throw new Error(`executions layout: row ${String(row.id)} has no job_id; the hermes schema drifted`)
    }
    return executionInstantOf(row.occurred_at) > sinceMs
  })
  return kept.reverse()
}

/** One `cron/jobs.json` entry (only the fields the adapter reads). */
interface HermesJobJson {
  readonly id?: unknown
  readonly name?: unknown
  readonly schedule?: { readonly display?: unknown; readonly expr?: unknown }
  readonly script?: unknown
  readonly prompt?: unknown
  readonly last_run_at?: unknown
  readonly last_status?: unknown
}

/** Options of the adapter (all injectable so tests replay fixtures). */
export interface HermesOptions {
  readonly config: FleetSourceConfig
  readonly run: RunRemote
  /** Secret strings masked out of every message before it leaves the adapter. */
  readonly secrets?: readonly (string | undefined)[]
  readonly now?: () => Date
  readonly log?: (line: string) => void
  /** Directories consulted before `file:` URIs (empty in production). */
  readonly allowDirs?: readonly string[]
}

/** Values stored between calls for one stream. */
interface HermesCursors {
  /** nas layout: numeric `cron_run_events` id; executions layout: UTC ISO watermark. */
  readonly runs?: number | string
  readonly log?: FileMark
  /** executions layout: UTC ISO watermark of the failed-row stream. */
  readonly err?: string
}

/**
 * Group raw events into runs: one `run` row plus, when the same job has a
 * `script_error` at the same instant, a failed outcome (probes/hermes.md §4).
 * @param rows - rows pulled by the incremental query.
 * @returns run records; orphan `script_error` rows without a matching `run` are
 * still reported as failed runs (the event existed, the run row may be older).
 */
export function runsFromRows(rows: readonly HermesRunRow[]): FleetRun[] {
  const groups = new Map<string, { jobId: string; at: string; error?: string; sawRun: boolean }>()
  for (const row of rows) {
    const key = `${row.job_id}|${row.occurred_at}`
    const slot = groups.get(key) ?? { jobId: row.job_id, at: row.occurred_at, sawRun: false }
    if (row.event_type === 'run') slot.sawRun = true
    if (row.event_type === 'script_error') slot.error = row.detail ?? row.event_type
    groups.set(key, slot)
  }
  const runs: FleetRun[] = []
  for (const slot of groups.values()) {
    // measured shape: `run` opens a job's activity and `script_error` marks the failure
    const status: FleetRunStatus = slot.error === undefined ? 'ok' : 'failed'
    const run: FleetRun = { jobId: slot.jobId, startedAt: slot.at, status }
    if (slot.error !== undefined) runs.push({ ...run, finishedAt: slot.at, exitDetail: slot.error })
    else runs.push(run)
  }
  return runs
}

/** Map a hermes `last_status` word to the adapter status vocabulary. */
function statusOf(word: unknown): FleetRunStatus | null {
  if (word === 'ok') return 'ok'
  if (word === 'error' || word === 'failed') return 'failed'
  if (word === 'timeout') return 'timeout'
  return null
}

/**
 * The job's own sentence about what it does: the first line of its prompt (the
 * `name` alone — `diag-cron-health-6h` — says nothing to a reader), else the
 * entry script, else null.
 */
export function descriptionOf(entry: HermesJobJson): string | null {
  const prompt = typeof entry.prompt === 'string' ? entry.prompt : ''
  const firstLine = prompt.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '')[0] ?? ''
  if (firstLine !== '') return firstLine.length > 90 ? `${firstLine.slice(0, 90)}…` : firstLine
  const script = typeof entry.script === 'string' ? entry.script : ''
  return script === '' ? null : `运行脚本 ${script}`
}

/** One entry of `jobs.json`. */
export function jobOf(raw: unknown, jobId: string): FleetJob {
  const entry = (raw ?? {}) as HermesJobJson
  const schedule = entry.schedule ?? {}
  const expr = typeof schedule.display === 'string' ? schedule.display : typeof schedule.expr === 'string' ? schedule.expr : null
  return {
    id: typeof entry.id === 'string' ? entry.id : jobId,
    name: typeof entry.name === 'string' && entry.name !== '' ? entry.name : jobId,
    schedule: expr,
    script: typeof entry.script === 'string' ? entry.script : null,
    description: descriptionOf(entry),
    lastRunAt: typeof entry.last_run_at === 'string' ? entry.last_run_at : null,
    lastStatus: statusOf(entry.last_status),
  }
}

/** Parse the `cron/jobs.json` payload. */
export function parseJobsJson(text: string): readonly HermesJobJson[] {
  const parsed = JSON.parse(text) as { jobs?: unknown } | unknown[]
  const jobs = Array.isArray(parsed) ? parsed : Array.isArray((parsed as { jobs?: unknown }).jobs) ? ((parsed as { jobs: unknown[] }).jobs) : []
  return jobs as readonly HermesJobJson[]
}

/** severity word → contract severity. */
function severityOf(word: string): ErrorSeverity {
  return word === 'CRITICAL' ? 'critical' : 'error'
}

/** How many runs of one job the board keeps for the 近十次 tally. */
const RECENT_RUNS_KEEP = 10

/** The one SQL that fills the 近十次 column (executions layout, newest first). */
export function recentRunsSql(): string {
  return `SELECT job_id, status, COALESCE(finished_at, started_at, claimed_at, scheduled_instant) AS occurred_at FROM executions ORDER BY occurred_at DESC LIMIT 600`
}

/** The single SQL the adapter issues for the run stream (design §5.2). */
export function runsSql(lastId: number): string {
  return `SELECT id,job_id,event_type,status,detail,occurred_at FROM cron_run_events WHERE id > ${String(lastId)} ORDER BY id`
}

/** Parse the `stat -c '%d %i %s'` output into a mark. */
export function markOf(statOut: string, fallbackSize: number): { size: number; inode: string } {
  const parts = statOut.trim().split(/\s+/)
  if (parts.length < 3) return { size: fallbackSize, inode: 'unknown' }
  return { inode: `${parts[0]}.${parts[1]}`, size: Number(parts[2]) }
}

/**
 * The hermes SSH adapter.
 */
export class HermesSshAdapter implements FleetSource {
  readonly id: string
  readonly kind = 'hermes-ssh' as const
  private readonly options: HermesOptions
  private readonly target: SshTarget
  private readonly dbPath: string
  private readonly jobsJson: string
  private readonly errorsLog: string
  private readonly layout: 'nas' | 'executions'
  private readonly runsQuery: string | undefined

  constructor(options: HermesOptions) {
    this.options = options
    this.id = options.config.id
    const ssh = options.config.ssh
    if (ssh === undefined) throw new Error(`hermes-ssh source ${options.config.id} has no ssh block`)
    this.target = { host: ssh.host, sshOptions: ssh.sshOptions, connectTimeoutSec: 10 }
    this.dbPath = ssh.dbPath ?? HERMES_DEFAULTS.dbPath
    this.jobsJson = ssh.jobsJson ?? HERMES_DEFAULTS.jobsJson
    this.errorsLog = ssh.errorsLog ?? HERMES_DEFAULTS.errorsLog
    this.layout = ssh.layout ?? 'nas'
    this.runsQuery = ssh.runsQuery
  }

  private log(line: string): void {
    this.options.log?.(line)
  }

  /** Read the whole `cron/jobs.json` through stat + tail. */
  async listJobs(signal?: AbortSignal): Promise<FleetJob[]> {
    const stat = await this.options.run({ kind: 'stat', format: '%s', path: this.jobsJson }, signal)
    if (stat.code !== 0) throw new Error(`jobs.json stat failed rc=${String(stat.code)}`)
    const size = Number(stat.stdout.trim())
    const tail = await this.options.run({ kind: 'tail-bytes', path: this.jobsJson, bytes: size }, signal)
    if (tail.code !== 0) throw new Error(`jobs.json read failed rc=${String(tail.code)}`)
    const entries = parseJobsJson(tail.stdout)
    const jobs = entries.map((entry, index) => jobOf(entry, typeof entry.id === 'string' ? entry.id : `job-${String(index)}`))
    const recent = await this.recentRunsByJob(signal)
    if (recent.size === 0) return jobs
    return jobs.map((job) => ({ ...job, recentRuns: recent.get(job.id) ?? [] }))
  }

  /**
   * The last runs of every job, newest first (executions layout only).
   * One read, then grouped in memory: the tallies feed the 近十次 column, which
   * used to be a single green streak nobody could read.
   */
  async recentRunsByJob(signal?: AbortSignal): Promise<Map<string, { at: string; status: FleetRunStatus }[]>> {
    const out = new Map<string, { at: string; status: FleetRunStatus }[]>()
    if (this.layout !== 'executions') return out
    const result = await this.options.run({ kind: 'sqlite-json', dbPath: this.dbPath, sql: recentRunsSql() }, signal)
    if (result.code !== 0) return out
    const rows = parseJsonRows<{ job_id?: unknown; status?: unknown; occurred_at?: unknown }>(result.stdout)
    for (const row of rows) {
      const jobId = typeof row.job_id === 'string' ? row.job_id : ''
      const at = typeof row.occurred_at === 'string' ? row.occurred_at : ''
      const word = typeof row.status === 'string' ? row.status : ''
      if (jobId === '' || at === '') continue
      // `completed` is hermes' word for a green run; `running` is still going.
      const status: FleetRunStatus | null =
        word === 'completed' || word === 'ok' || word === 'success' ? 'ok'
        : word === 'failed' || word === 'error' ? 'failed'
        : word === 'timeout' ? 'timeout'
        : word === 'running' ? 'running'
        : null
      if (status === null) continue
      const lane = out.get(jobId) ?? []
      if (lane.length >= RECENT_RUNS_KEEP) continue
      lane.push({ at, status })
      out.set(jobId, lane)
    }
    return out
  }

  /** Incremental run ledger: nas reads `cron_run_events` (id > lastId), executions reads the windowed `executions` table. */
  async fetchRuns(cursor: SinceCursor | null, signal?: AbortSignal): Promise<{ runs: FleetRun[]; cursor: SinceCursor }> {
    const state = decodeCursor(cursor)
    if (this.layout === 'executions') return this.fetchRunsExecutions(state)
    const lastId = typeof state.runs === 'number' ? state.runs : 0
    const result = await this.options.run({ kind: 'sqlite-json', dbPath: this.dbPath, sql: runsSql(lastId) }, signal)
    if (result.code !== 0) throw new Error(`cron_run_events read failed rc=${String(result.code)}`)
    const rows = parseJsonRows<HermesRunRow>(result.stdout)
    const runs = runsFromRows(rows)
    const maxId = rows.reduce((max, row) => Math.max(max, Number(row.id)), lastId)
    const next: HermesCursors = { ...state, runs: maxId }
    return { runs, cursor: { token: JSON.stringify(next) } }
  }

  /** Executions branch of {@link fetchRuns}: windowed pull, instant-filtered, ISO watermark. */
  private async fetchRunsExecutions(state: HermesCursors): Promise<{ runs: FleetRun[]; cursor: SinceCursor }> {
    const sinceMs = typeof state.runs === 'string' ? executionInstantOf(state.runs) : 0
    const sql = this.runsQuery === undefined ? executionsRunsSql() : this.runsQuery.replace(/\{since\}/g, new Date(sinceMs).toISOString())
    const result = await this.options.run({ kind: 'sqlite-json', dbPath: this.dbPath, sql }, undefined)
    if (result.code !== 0) throw new Error(`executions read failed rc=${String(result.code)}`)
    const rows = executionsAfter(parseJsonRows<ExecutionRow>(result.stdout), sinceMs)
    const runs: FleetRun[] = rows.map((row) => {
      const status = executionStatusOf(row.status)
      const at = new Date(executionInstantOf(row.occurred_at)).toISOString()
      const run: FleetRun = { jobId: row.job_id, startedAt: at, status }
      if (status === 'running') return run
      const finishedAt = at
      if (status === 'failed') return { ...run, finishedAt, exitDetail: row.detail ?? 'failed' }
      return { ...run, finishedAt }
    })
    const watermark = rows.reduce((max, row) => Math.max(max, executionInstantOf(row.occurred_at)), sinceMs)
    const next: HermesCursors = { ...state, runs: new Date(watermark).toISOString() }
    return { runs, cursor: { token: JSON.stringify(next) } }
  }

  /** Incremental error stream: executions layout adds the failed-run rows; `errors.log` tail reading is unchanged. */
  async fetchErrorEntries(cursor: SinceCursor | null, signal?: AbortSignal): Promise<{ entries: ErrorEntry[]; cursor: SinceCursor }> {
    const state = decodeCursor(cursor)
    const entries: ErrorEntry[] = []
    let next: HermesCursors = { ...state }
    if (this.layout === 'executions') {
      const sinceMs = typeof state.err === 'string' ? executionInstantOf(state.err) : 0
      const result = await this.options.run({ kind: 'sqlite-json', dbPath: this.dbPath, sql: executionsErrorsSql() }, signal)
      if (result.code !== 0) throw new Error(`executions failed-rows read failed rc=${String(result.code)}`)
      const failed = executionsAfter(parseJsonRows<ExecutionRow>(result.stdout), sinceMs)
      for (const row of failed) {
        if (row.detail === null || row.detail === '') continue
        entries.push({
          sourceId: this.id,
          jobId: row.job_id,
          occurredAt: new Date(executionInstantOf(row.occurred_at)).toISOString(),
          severity: 'error',
          message: redact(row.detail, this.options.secrets ?? this.defaultSecrets()),
          raw: `${this.id}:executions:${row.id}`,
        })
      }
      const watermark = failed.reduce((max, row) => Math.max(max, executionInstantOf(row.occurred_at)), sinceMs)
      next = { ...next, err: new Date(watermark).toISOString() }
    }
    const mark = state.log ?? null
    const read = await this.readLog(mark, signal)
    if (read.text !== '') {
      const lines = parseLogLines('hermes-errors', read.text.split('\n'))
      for (const line of lines) {
        if (line.level !== 'error' && line.level !== 'warning' && line.level !== 'critical') continue
        const message = redact(line.message, this.options.secrets ?? this.defaultSecrets())
        entries.push({ sourceId: this.id, occurredAt: line.occurredAt, severity: severityOf(line.level.toUpperCase()), message, raw: `${this.errorsLog}@${String(read.offset)}` })
      }
    }
    return { entries, cursor: { token: JSON.stringify({ ...next, log: read.next }) } }
  }

  /** Connectivity probe: `stat` on the database with a wall-clock round trip. */
  async health(signal?: AbortSignal): Promise<SourceHealth> {
    const startedAt = (this.options.now ?? (() => new Date()))().getTime()
    const result = await this.options.run({ kind: 'stat', format: '%Y', path: this.dbPath }, signal)
    const elapsed = (this.options.now ?? (() => new Date()))().getTime() - startedAt
    const checkedAt = new Date().toISOString()
    if (result.code !== 0) {
      return { sourceId: this.id, state: 'down', latencyMs: elapsed, checkedAt, consecutiveFailures: 1, message: `stat failed rc=${String(result.code)}` }
    }
    return { sourceId: this.id, state: 'up', latencyMs: elapsed, checkedAt, consecutiveFailures: 0, message: null }
  }

  /** Secrets masked out of log lines when the caller did not pass any. */
  private defaultSecrets(): readonly (string | undefined)[] {
    return this.options.allowDirs ?? []
  }

  /** Read the tail window and advance the offset (stat + wc -c + tail -c). */
  private async readLog(mark: FileMark | null, signal?: AbortSignal): Promise<{ text: string; next: FileMark; offset: number; rotated: boolean; dropped: boolean }> {
    const stat = await this.options.run({ kind: 'stat', format: '%d %i %s', path: this.errorsLog }, signal)
    const wc = await this.options.run({ kind: 'wc-c', path: this.errorsLog }, signal)
    if (stat.code !== 0 || wc.code !== 0) throw new Error(`errors.log stat failed rc=${String(stat.code)}/${String(wc.code)}`)
    const current = markOf(stat.stdout, Number(wc.stdout.trim().split(/\s+/)[0] ?? 0))
    const tail = await this.options.run({ kind: 'tail-bytes', path: this.errorsLog, bytes: HERMES_LOG_WINDOW_BYTES }, signal)
    if (tail.code !== 0) throw new Error(`errors.log read failed rc=${String(tail.code)}`)
    const result = advance(mark, current, tail.stdout, HERMES_LOG_WINDOW_BYTES)
    if (result.rotated) this.log(`hermes ${this.id}: errors.log rotated (offset reset)`)
    if (result.dropped) this.log(`hermes ${this.id}: errors.log window overflow (dropped bytes counted)`)
    return result
  }
}

/** Parse a `sqlite3 -json` payload into typed rows. */
export function parseJsonRows<T>(stdout: string): T[] {
  const text = stdout.trim()
  if (text === '') return []
  const parsed: unknown = JSON.parse(text)
  if (Array.isArray(parsed)) return parsed as T[]
  return [parsed as T]
}

/** Parse a cursor token defensively. */
function safeParse<T>(token: string): T {
  try {
    return JSON.parse(token) as T
  } catch {
    return {} as T
  }
}

/** Decode a stream cursor; a null or unparsable token means "from the beginning". */
function decodeCursor(cursor: SinceCursor | null): HermesCursors {
  if (cursor === null) return {}
  return safeParse<HermesCursors>(cursor.token)
}
