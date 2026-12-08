import { describe, expect, it } from 'vitest'
import type { FleetSourceConfig } from '../contracts/fleet-source.ts'
import {
  EXECUTIONS_WINDOW_ROWS,
  HermesSshAdapter,
  executionsAfter,
  executionsErrorsSql,
  executionsRunsSql,
  executionStatusOf,
  type ExecutionRow,
} from '../packages/agent-cron-dashboard/src/fleet/hermes-ssh.ts'
import type { RemoteReadonly, RemoteResult } from '../packages/agent-cron-dashboard/src/fleet/ssh-exec.ts'

/**
 * Executions layout replay (fix plan B): the thunder hermes keeps its run
 * ledger in `cron/executions.db` — 32-hex ids, `completed`/`failed` status
 * words, `+08:00` ISO instants. Fixture rows follow the measured sample.
 */
const HEX = ['a1b2c3d4e5f60718293a4b5c6d7e8f10', 'b2c3d4e5f60718293a4b5c6d7e8f10a1', 'c3d4e5f60718293a4b5c6d7e8f10a1b2'] as const

function fixtureRows(): ExecutionRow[] {
  return [
    { id: HEX[0]!, job_id: 'diag-systemd-health-1h', status: 'completed', detail: null, occurred_at: '2026-12-08T10:20:00+08:00' },
    { id: HEX[1]!, job_id: 'halogen-metrics-report-10am', status: 'failed', detail: 'exit 3: probe timeout', occurred_at: '2026-12-08T10:00:00+08:00' },
    { id: HEX[2]!, job_id: 'diag-cron-health-6h', status: 'running', detail: null, occurred_at: '2026-12-08T09:40:00+08:00' },
  ]
}

const executionsConfig: FleetSourceConfig = {
  id: 'thunder-cron',
  kind: 'hermes-ssh',
  ssh: {
    host: 'thunder',
    jobsJson: '/home/nawenyu/.hermes/cron/jobs.json',
    dbPath: '/home/nawenyu/.hermes/cron/executions.db',
    errorsLog: '/home/nawenyu/.hermes/logs/errors.log',
    layout: 'executions',
  },
}

/** A remote stub that answers the executions queries from a scripted map and records every command. */
function stubRemote(answers: { stat?: string; wc?: string; tail?: string; runsSql?: ExecutionRow[] | string; errorsSql?: ExecutionRow[] | string; failSql?: { code: number } }) {
  const calls: Array<{ kind: string; sql?: string; path?: string }> = []
  const run = async (read: RemoteReadonly): Promise<RemoteResult> => {
    const sql = read.kind === 'sqlite-json' ? read.sql : undefined
    calls.push({ kind: read.kind, sql, path: 'path' in read ? read.path : undefined })
    if (read.kind === 'sqlite-json') {
      if (answers.failSql !== undefined) return { code: answers.failSql.code, stdout: '', stderr: 'boom' }
      const payload = sql?.includes("status = 'failed'") ? answers.errorsSql ?? [] : answers.runsSql ?? []
      return { code: 0, stdout: JSON.stringify(payload), stderr: '' }
    }
    const out =
      read.kind === 'stat' ? answers.stat ?? '0' :
      read.kind === 'wc-c' ? answers.wc ?? '0' :
      answers.tail ?? ''
    return { code: 0, stdout: out.endsWith('\n') ? out : `${out}\n`, stderr: '' }
  }
  return { calls, run }
}

describe('hermes executions layout (fix plan B replay)', () => {
  it('keeps the built-in window SELECT bounded and newest-first', () => {
    expect(executionsRunsSql()).toContain(`LIMIT ${String(EXECUTIONS_WINDOW_ROWS)}`)
    expect(executionsRunsSql()).toContain('COALESCE(finished_at, started_at, claimed_at, scheduled_instant)')
    expect(executionsErrorsSql()).toContain("status = 'failed'")
  })

  it('maps the measured status words onto the closed FleetRunStatus set', () => {
    expect(executionStatusOf('completed')).toBe('ok')
    expect(executionStatusOf('failed')).toBe('failed')
    expect(executionStatusOf('running')).toBe('running')
    expect(executionStatusOf('cancelled')).toBe('timeout')
    expect(executionStatusOf(null)).toBe('timeout')
  })

  it('pulls the fixture window and maps completed/failed/running onto runs with a UTC watermark cursor', async () => {
    const stub = stubRemote({ runsSql: fixtureRows() })
    const adapter = new HermesSshAdapter({ config: executionsConfig, run: stub.run })
    const pulled = await adapter.fetchRuns(null)
    expect(pulled.runs).toHaveLength(3)
    // The adapter answers ascending (the window query is newest-first, reversed after the instant filter).
    // running → no finishedAt.
    expect(pulled.runs[0]).toEqual({ jobId: 'diag-cron-health-6h', startedAt: '2026-12-08T01:40:00.000Z', status: 'running' })
    // failed → failed with the error text as exitDetail; instants normalized from +08:00 to UTC.
    expect(pulled.runs[1]).toEqual({ jobId: 'halogen-metrics-report-10am', startedAt: '2026-12-08T02:00:00.000Z', status: 'failed', finishedAt: '2026-12-08T02:00:00.000Z', exitDetail: 'exit 3: probe timeout' })
    // completed → ok with a finish instant.
    expect(pulled.runs[2]).toEqual({ jobId: 'diag-systemd-health-1h', startedAt: '2026-12-08T02:20:00.000Z', status: 'ok', finishedAt: '2026-12-08T02:20:00.000Z' })
    // The cursor is the max instant as UTC ISO.
    const state = JSON.parse(pulled.cursor.token) as { runs?: string }
    expect(state.runs).toBe('2026-12-08T02:20:00.000Z')
    // The window query hit the configured executions database.
    expect(stub.calls.some((call) => call.kind === 'sqlite-json' && call.sql?.includes('FROM executions'))).toBe(true)
  })

  it('returns nothing on the second pull of the same window (strictly-after cursor)', async () => {
    const stub = stubRemote({ runsSql: fixtureRows() })
    const adapter = new HermesSshAdapter({ config: executionsConfig, run: stub.run })
    const first = await adapter.fetchRuns(null)
    const second = await adapter.fetchRuns(first.cursor)
    expect(second.runs).toEqual([])
    const state = JSON.parse(second.cursor.token) as { runs?: string }
    expect(state.runs).toBe('2026-12-08T02:20:00.000Z')
  })

  it('picks up a later run beyond the watermark and advances the cursor', async () => {
    const stub = stubRemote({ runsSql: fixtureRows() })
    const adapter = new HermesSshAdapter({ config: executionsConfig, run: stub.run })
    const first = await adapter.fetchRuns(null)
    stub.calls.length = 0
    const later: ExecutionRow[] = [...fixtureRows(), { id: 'd4e5f60718293a4b5c6d7e8f10a1b2c3', job_id: 'diag-systemd-health-1h', status: 'completed', detail: null, occurred_at: '2026-12-08T11:30:00+08:00' }]
    const stub2 = stubRemote({ runsSql: later })
    const adapter2 = new HermesSshAdapter({ config: executionsConfig, run: stub2.run })
    const second = await adapter2.fetchRuns(first.cursor)
    expect(second.runs).toHaveLength(1)
    expect(second.runs[0]).toEqual({ jobId: 'diag-systemd-health-1h', startedAt: '2026-12-08T03:30:00.000Z', status: 'ok', finishedAt: '2026-12-08T03:30:00.000Z' })
  })
  it('feeds failed rows into the error stream with severity error and its own cursor', async () => {
    const stub = stubRemote({ runsSql: [], errorsSql: fixtureRows().filter((row) => row.status === 'failed') })
    const adapter = new HermesSshAdapter({ config: executionsConfig, run: stub.run })
    const pulled = await adapter.fetchErrorEntries(null)
    const fromExecutions = pulled.entries.filter((entry) => entry.raw.includes('executions'))
    expect(fromExecutions).toHaveLength(1)
    expect(fromExecutions[0]).toMatchObject({ sourceId: 'thunder-cron', jobId: 'halogen-metrics-report-10am', severity: 'error', message: 'exit 3: probe timeout' })
    const state = JSON.parse(pulled.cursor.token) as { err?: string }
    expect(state.err).toBe('2026-12-08T02:00:00.000Z')
    // Second pull of the same window: the failed row is not re-reported.
    const again = await adapter.fetchErrorEntries(pulled.cursor)
    expect(again.entries.filter((entry) => entry.raw.includes('executions'))).toEqual([])
  })

  it('skips failed rows without an error text instead of emitting an empty message', async () => {
    const rows: ExecutionRow[] = [{ id: HEX[1]!, job_id: 'halogen-metrics-report-10am', status: 'failed', detail: null, occurred_at: '2026-12-08T10:00:00+08:00' }]
    const stub = stubRemote({ runsSql: [], errorsSql: rows })
    const adapter = new HermesSshAdapter({ config: executionsConfig, run: stub.run })
    const pulled = await adapter.fetchErrorEntries(null)
    expect(pulled.entries.filter((entry) => entry.raw.includes('executions'))).toEqual([])
  })

  it('fails loud when the executions schema drifts (unparseable instant, missing job_id)', () => {
    const drifted: ExecutionRow[] = [{ id: HEX[0]!, job_id: 'x', status: 'completed', detail: null, occurred_at: 'not-a-date' }]
    expect(() => executionsAfter(drifted, 0)).toThrow(/schema drifted/)
    const noJob: ExecutionRow[] = [{ id: HEX[0]!, job_id: '', status: 'completed', detail: null, occurred_at: '2026-12-08T10:20:00+08:00' }]
    expect(() => executionsAfter(noJob, 0)).toThrow(/job_id/)
  })

  it('surfaces a failing executions query as a thrown read error (never a silent empty)', async () => {
    const stub = stubRemote({ runsSql: [], failSql: { code: 8 } })
    const adapter = new HermesSshAdapter({ config: executionsConfig, run: stub.run })
    await expect(adapter.fetchRuns(null)).rejects.toThrow(/executions read failed rc=8/)
  })

  it('honors a configured runsQuery override with the {since} placeholder', async () => {
    const override = 'SELECT id, job_id, status, error AS detail, finished_at AS occurred_at FROM executions WHERE finished_at > \'{since}\' ORDER BY finished_at'
    const config: FleetSourceConfig = { ...executionsConfig, ssh: { ...executionsConfig.ssh!, runsQuery: override } }
    const stub = stubRemote({ runsSql: fixtureRows() })
    const adapter = new HermesSshAdapter({ config, run: stub.run })
    await adapter.fetchRuns(null)
    const issued = stub.calls.find((call) => call.kind === 'sqlite-json')?.sql ?? ''
    expect(issued).toContain("finished_at > '1970-01-01T00:00:00.000Z'")
  })

  it('reads jobs.json from the configured path (thunder home, not the /root default)', async () => {
    const jobs = JSON.stringify({ jobs: [{ id: 'diag-systemd-health-1h', name: 'systemd health', last_status: 'ok' }] })
    const stub = stubRemote({ stat: String(jobs.length), tail: jobs })
    const adapter = new HermesSshAdapter({ config: executionsConfig, run: stub.run })
    const listed = await adapter.listJobs()
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ id: 'diag-systemd-health-1h', name: 'systemd health', lastStatus: 'ok' })
    const tailCall = stub.calls.find((call) => call.kind === 'tail-bytes')
    expect(tailCall?.path).toBe('/home/nawenyu/.hermes/cron/jobs.json')
  })
})
