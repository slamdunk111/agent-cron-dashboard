import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { AgentSessionRecord, SourceHealth } from '../contracts/records.ts'
import type { FleetSource, FleetSourceConfig } from '../contracts/fleet-source.ts'
import { validateWorkbenchConfig, ConfigValidationError } from '../contracts/config-validate.ts'
import { maskSecrets } from '../packages/agent-cron-dashboard/src/fleet/secret-mask.ts'
import { P5_EMITTABLE_KINDS } from '../packages/agent-cron-dashboard/src/fleet/grade-fleet.ts'
import {
  AGENT_ENGINES,
  PROBE_TIMEOUT_MS,
  agentSessionKey,
  boundCursor,
  decodeCursor,
  engineProcessPresent,
  parseProbeReport,
  runStatusOf,
  uiStateOf,
} from '../packages/agent-cron-dashboard/src/fleet/agent-status-ssh.ts'
import { AgentStatusSshAdapter } from '../packages/agent-cron-dashboard/src/fleet/agent-status-ssh.ts'
import { FleetWatchService } from '../packages/agent-cron-dashboard/src/fleet/fleet-watch.ts'
import type { RemoteReadonly, RemoteResult, RunRemote } from '../packages/agent-cron-dashboard/src/fleet/ssh-exec.ts'
import { buildRemoteCommand, makeRunRemote } from '../packages/agent-cron-dashboard/src/fleet/ssh-exec.ts'
import { SEGMENT_CAPS, snapshotOf, type DomainTables } from '../packages/agent-cron-dashboard/src/ui/p7-routes.ts'

const NOW = new Date('2026-12-02T10:21:01.105Z')
const REPORT = JSON.parse(readFileSync(new URL('../fixtures/agent/probe-report.gmk.json', import.meta.url), 'utf8')) as Record<string, unknown>
const CAP_ROWS = JSON.parse(readFileSync(new URL('../fixtures/agent/sessions-73.json', import.meta.url), 'utf8')) as AgentSessionRecord[]
const PROBE_PATH = fileURLToPath(new URL('../packages/agent-cron-dashboard/assets/agent_status_probe.py', import.meta.url))

function config(id = 'agent-gmk'): FleetSourceConfig {
  return { id, kind: 'agent-status-ssh', label: 'gmk', ssh: { host: 'gmk' } }
}

/** A RunRemote stub that answers one canned probe body and records every read. */
function stubRun(body: unknown, code = 0): { run: RunRemote; reads: RemoteReadonly[] } {
  const reads: RemoteReadonly[] = []
  const run: RunRemote = async (read) => {
    reads.push(read)
    return { code, stdout: typeof body === 'string' ? body : JSON.stringify(body), stderr: '' }
  }
  return { run, reads }
}

function adapter(body: unknown, options: { code?: number; machine?: string } = {}): { adapter: AgentStatusSshAdapter; reads: RemoteReadonly[] } {
  const stub = stubRun(body, options.code ?? 0)
  const instance = new AgentStatusSshAdapter({
    config: config(),
    run: stub.run,
    probeScript: 'print("{}")',
    machine: options.machine ?? 'gmk',
    now: () => NOW,
  })
  return { adapter: instance, reads: stub.reads }
}

function withState(id: string, state: string): Record<string, unknown> {
  const report = structuredClone(REPORT) as { engines: Record<string, { sessions: Array<Record<string, unknown>> }> }
  for (const engine of Object.values(report.engines)) {
    for (const session of engine.sessions) if (session.id === id) session.state = state
  }
  return report
}

function emptyReport(): Record<string, unknown> {
  const report = structuredClone(REPORT) as { engines: Record<string, { sessions: unknown[] }> }
  for (const engine of Object.values(report.engines)) engine.sessions = []
  return report
}

function tableOf<T>(rows: Record<string, T>) {
  return { get: (key: string) => rows[key], keys: () => Object.keys(rows) }
}

describe('U1: the probe report maps onto jobs, runs, errors and sessions', () => {
  it('issues exactly one probe-exec read carrying the script on stdin', async () => {
    const { adapter: source, reads } = adapter(REPORT)
    await Promise.all([source.listJobs(), source.fetchRuns(null), source.fetchErrorEntries(null), source.health(), source.fetchSessions()])
    expect(reads).toHaveLength(1)
    expect(reads[0]).toEqual({ kind: 'probe-exec', script: 'print("{}")', args: ['--engine=all'], timeoutMs: PROBE_TIMEOUT_MS })
  })

  it('one job per engine, slot status = most severe session state', async () => {
    const { adapter: source } = adapter(REPORT)
    const jobs = await source.listJobs()
    expect(jobs.map((job) => job.id)).toEqual([...AGENT_ENGINES])
    expect(jobs[0]!.name).toBe('omo (gmk)')
    expect(jobs[0]!.lastStatus).toBe('running')
    expect(jobs[2]!.lastStatus).toBe('timeout')
    expect(jobs[0]!.schedule).toBeNull()
    expect(jobs[0]!.script).toBeNull()
    const absent = structuredClone(REPORT) as { engines: Record<string, { present: boolean }> }
    absent.engines.opencode!.present = false
    const { adapter: source2 } = adapter(absent)
    const jobs2 = await source2.listJobs()
    expect(jobs2[1]!.name).toBe('opencode (gmk) (absent)')
    expect(jobs2[1]!.lastStatus).toBeNull()
  })

  it('enumerates every session with the four-state badge, model and tokens', async () => {
    const { adapter: source } = adapter(REPORT)
    const records = await source.fetchSessions()
    expect(records).toHaveLength(6)
    const byId = new Map(records.map((record) => [record.sessionId, record]))
    expect(byId.get('57b032d9-93ab-4f3d-8d10-77e6c0a1b220')!.state).toBe('waiting')
    expect(byId.get('57b032d9-93ab-4f3d-8d10-77e6c0a1b220')!.waitingOn).toBe('waiting user')
    expect(byId.get('zc-0001')!.state).toBe('running')
    expect(byId.get('zc-0002')!.state).toBe('failed')
    expect(byId.get('ses_7a02')!.model).toBeNull()
    expect(byId.get('zc-0002')!.tokensToday).toBe(0)
    expect(byId.get('c38bd6d3-2f5a-4c1e-9b73-0aa1d2e3f401')!.machine).toBe('gmk')
    // The session key replaces `/` inside ids so a per-record domain cannot reject it.
    expect(agentSessionKey('agent-gmk', 'omo', 'a/b')).toBe('agent-gmk:omo:a_b')
  })

  it('keeps the closed error list and deduplicates through the cursor', async () => {
    const { adapter: source } = adapter(REPORT)
    const first = await source.fetchErrorEntries(null)
    const kinds = first.entries.map((entry) => entry.severity)
    expect(kinds).toEqual(['critical', 'critical', 'error'])
    expect(first.entries.map((entry) => entry.message)).toEqual([
      'agent process absent on gmk/omo',
      'agent heartbeat lost on gmk/zcode',
      'zcode session error (zc-0002): length',
    ])
    const second = await source.fetchErrorEntries(first.cursor)
    expect(second.entries).toEqual([])
  })

  it('a failing probe is down health, never a thrown round and never an error entry', async () => {
    const { adapter: source } = adapter('not json', { code: 1 })
    expect(await source.listJobs()).toEqual([])
    expect((await source.fetchRuns(null)).runs).toEqual([])
    expect((await source.fetchErrorEntries(null)).entries).toEqual([])
    const health = await source.health()
    expect(health.state).toBe('down')
    expect(health.message).toContain('probe rc=1')
  })
})

describe('U3/U4: snapshot diff migrations and the bounded cursor', () => {
  it('records a baseline without events, but surfaces an already-failed session', async () => {
    const { adapter: source } = adapter(REPORT)
    const first = await source.fetchRuns(null)
    // Two sessions are failed/timeout on first sight: the baseline must not swallow them.
    expect(first.runs.map((run) => run.status).sort()).toEqual(['failed', 'timeout'])
    expect(first.runs[0]!.exitDetail).toContain('zc-000')
    const cursor = decodeCursor(first.cursor)
    expect(Object.keys(cursor.sessions ?? {})).toHaveLength(6)
  })

  it('emits one run per changed session and treats a corrupt token as a baseline', async () => {
    const { adapter: source } = adapter(REPORT)
    const baseline = await source.fetchRuns(null)
    const { adapter: changed } = adapter(withState('c38bd6d3-2f5a-4c1e-9b73-0aa1d2e3f401', 'idle'))
    const second = await changed.fetchRuns(baseline.cursor)
    expect(second.runs.map((run) => run.jobId)).toContain('omo')
    expect(second.runs[0]!.status).toBe('ok')
    const corrupt = await changed.fetchRuns({ token: 'not-json' })
    expect(corrupt.runs.map((run) => run.status).sort()).toEqual(['failed', 'timeout'])
  })

  it('a session that left the snapshot becomes a named terminal run', async () => {
    const { adapter: source } = adapter(REPORT)
    const baseline = await source.fetchRuns(null)
    const { adapter: gone } = adapter(emptyReport())
    const closed = await gone.fetchRuns(baseline.cursor)
    expect(closed.runs).toHaveLength(6)
    expect(closed.runs.every((run) => run.status === 'ok' && run.exitDetail?.startsWith('session closed'))).toBe(true)
  })

  it('bounds the cursor at 200 slots, dropping terminal slots first', async () => {
    const slots: Record<string, { engine: string; state: 'ok' | 'failed'; updatedAt: string }> = {}
    for (let index = 0; index < 260; index += 1) {
      slots[`omo:${String(index)}`] = { engine: 'omo', state: index % 2 === 0 ? 'ok' : 'failed', updatedAt: `2026-12-02T10:${String(index % 60).padStart(2, '0')}:00.000Z` }
    }
    const bounded = boundCursor(slots) ?? {}
    expect(Object.keys(bounded)).toHaveLength(200)
    const kept = Object.values(bounded)
    expect(kept.filter((slot) => slot.state === 'failed').length).toBeGreaterThan(0)
  })
})

describe('U7: `/proc` cross-check and the engine->exe table', () => {
  it('maps the three engine exe families and refuses the generic node name', () => {
    expect(engineProcessPresent([{ exe: 'opencode' }], 'opencode')).toBe(true)
    expect(engineProcessPresent([{ exe: 'zcode-cli' }], 'zcode')).toBe(true)
    expect(engineProcessPresent([{ exe: 'zcode.real' }], 'zcode')).toBe(true)
    expect(engineProcessPresent([{ exe: 'node' }], 'omo')).toBe(false)
  })

  it('turns a running-but-dead presence into timeout plus a critical entry', async () => {
    const report = withState('zc-0001', 'timeout') as { engines: Record<string, { sessions: Array<Record<string, unknown>> }> }
    delete report.engines.zcode!.sessions[0]!.stopReason
    const { adapter: source } = adapter(report)
    const runs = await source.fetchRuns(null)
    expect(runs.runs.map((run) => run.status)).toContain('timeout')
    const errors = await source.fetchErrorEntries(null)
    expect(errors.entries.some((entry) => entry.severity === 'critical' && entry.message.includes('heartbeat lost'))).toBe(true)
  })

  it('derives the UI badge from the probe state word', () => {
    expect(uiStateOf({ id: 'x', state: 'running' })).toBe('running')
    expect(uiStateOf({ id: 'x', state: 'waiting' })).toBe('waiting')
    expect(uiStateOf({ id: 'x', state: 'failed' })).toBe('failed')
    expect(uiStateOf({ id: 'x', state: 'timeout' })).toBe('running')
    expect(uiStateOf({ id: 'x' })).toBe('unknown')
    expect(runStatusOf({ id: 'x', state: 'waiting' })).toBe('running')
  })
})

describe('U9/U10: the agents snapshot segment', () => {
  it('caps the agents segment at 72 rows without flagging the whole page', () => {
    const rows: Record<string, AgentSessionRecord> = {}
    for (const row of CAP_ROWS) rows[`${row.sourceId}:${row.engine}:${row.sessionId}`] = row
    const tables: Partial<DomainTables> = { agentSessions: tableOf(rows) }
    const snapshot = snapshotOf(tables, NOW)
    expect(SEGMENT_CAPS.agents).toBe(72)
    expect(snapshot.agents).toHaveLength(72)
    // No board renders `agents`; the header's truncated badge is about segments
    // the user actually reads (pr/issue/collab/jobs/ledger).
    expect(snapshot.truncated).toBe(false)
  })

  it('names the agent domain in missing[] when the table is absent', () => {
    const snapshot = snapshotOf({}, NOW)
    expect(snapshot.missing).toContain('workbench_fleet_agent_sessions')
    expect(snapshot.agents).toEqual([])
  })
})

describe('U2: the probe-exec whitelist', () => {
  const target = { host: 'gmk' }
  const deps = { spawn: async (): Promise<RemoteResult> => ({ code: 0, stdout: '{}', stderr: '' }) }

  it('builds python3 - with the fixed argument shape', () => {
    expect(buildRemoteCommand({ kind: 'probe-exec', script: 'x', args: ['--engine=all'], timeoutMs: 1 })).toBe('python3 - --engine=all')
    const run = makeRunRemote(target, deps)
    return expect(run({ kind: 'probe-exec', script: '', args: ['--engine=all'], timeoutMs: 1 })).rejects.toThrow('stdin would be missing')
  })

  it('refuses eight non-probe shapes before any process exists', async () => {
    const run = makeRunRemote(target, deps)
    const cases: RemoteReadonly[] = [
      { kind: 'probe-exec', script: 'x', args: ['-c'], timeoutMs: 1 } as never,
      { kind: 'probe-exec', script: 'x', args: ['--engine'], timeoutMs: 1 } as never,
      { kind: 'probe-exec', script: 'x', args: ['--engine=$(id)'], timeoutMs: 1 } as never,
      { kind: 'probe-exec', script: 'x', args: ['--engine=all;rm'], timeoutMs: 1 } as never,
      { kind: 'probe-exec', script: 'x', args: ['--ENGINE=all'], timeoutMs: 1 } as never,
      { kind: 'probe-exec', script: 'x', args: [`--engine=${'a'.repeat(65)}`], timeoutMs: 1 } as never,
      { kind: 'probe-exec', script: 'x', args: Array.from({ length: 17 }, () => '--a=b'), timeoutMs: 1 } as never,
      { kind: 'probe-exec', script: 'x', args: ['--engine=all', '|cat'], timeoutMs: 1 } as never,
    ]
    for (const probe of cases) await expect(run(probe)).rejects.toThrow()
  })
})

describe('U11/U14: probe selftest and the zero-drift red lines', () => {
  it('runs the probe selftest (red lines, no user write, body cap)', () => {
    const stdout = execFileSync('python3', [PROBE_PATH, '--selftest'], { encoding: 'utf8' })
    expect(stdout.trim()).toMatch(/^SELFTEST OK n=\d+$/)
  })

  it('keeps maskSecrets idempotent over every agent fixture string', () => {
    const dir = fileURLToPath(new URL('../fixtures/agent/', import.meta.url))
    for (const name of readdirSync(dir)) {
      const values = collectStrings(JSON.parse(readFileSync(dir + name, 'utf8')))
      for (const value of values) expect(maskSecrets(value)).toBe(value)
    }
  })

  it('keeps the P5 four-key vocabulary and the grader untouched', () => {
    expect([...P5_EMITTABLE_KINDS]).toEqual(['run-failed', 'run-recovered', 'source-health-down', 'source-health-recovered'])
    const grader = readFileSync(fileURLToPath(new URL('../packages/agent-cron-dashboard/src/fleet/grade-fleet.ts', import.meta.url)), 'utf8')
    expect(grader).not.toContain('agent-status')
    const events = readFileSync(fileURLToPath(new URL('../contracts/events.ts', import.meta.url)), 'utf8')
    expect(events).not.toContain('agent')
  })

  it('accepts the new config kind and refuses the keys it must not carry', () => {
    const ok = validateWorkbenchConfig({ withFleet: true, fleet: [{ id: 'agent-gmk', kind: 'agent-status-ssh', ssh: { host: 'gmk' } }] })
    expect(ok.withFleet).toBe(true)
    expect(ok.fleet[0]!.kind).toBe('agent-status-ssh')
    expect(() => validateWorkbenchConfig({ fleet: [{ id: 'a', kind: 'agent-status-ssh', ssh: { host: 'gmk', dbPath: '/x' } }] })).toThrow(ConfigValidationError)
    expect(() => validateWorkbenchConfig({ fleet: [{ id: 'a', kind: 'agent-status-ssh', ssh: { host: 'gmk' }, query: 'SELECT 1 FROM t' }] })).toThrow(/not accepted/)
    expect(() => validateWorkbenchConfig({ fleet: [{ id: 'a', kind: 'agent-status-ssh' }] })).toThrow(/ssh/)
  })
})

describe('U5: the watch persists sessions and only feeds the agent error sink', () => {
  function memoryTable<T>() {
    const map = new Map<string, T>()
    return {
      get: (key: string) => map.get(key),
      put: async (key: string, value: T) => {
        map.set(key, value)
      },
      keys: () => [...map.keys()],
      delete: async (key: string) => map.delete(key),
      size: () => map.size,
    }
  }

  function memTables() {
    const jobs = memoryTable<never>()
    const cursors = memoryTable<never>()
    const health = memoryTable<never>()
    const events = memoryTable<never>()
    const agentSessions = memoryTable<AgentSessionRecord>()
    return { jobs, cursors, health, events, agentSessions }
  }

  it('stores `<sourceId>:<engine>:<sessionId>` keys and prunes 48h-old unseen rows', async () => {
    const tables = memTables()
    let round = 0
    const source = {
      id: 'agent-gmk',
      kind: 'agent-status-ssh' as const,
      listJobs: async () => [],
      fetchRuns: async () => ({ runs: [], cursor: { token: 'r' } }),
      fetchErrorEntries: async () => ({ entries: [], cursor: { token: 'e' } }),
      health: async (): Promise<SourceHealth> => ({ sourceId: 'agent-gmk', state: 'up', latencyMs: 1, checkedAt: NOW.toISOString(), message: null, consecutiveFailures: 0 }),
      fetchSessions: async () => (round === 0 ? CAP_ROWS.slice(0, 3) : []),
    }
    const watch = new FleetWatchService({ sources: [source], tables: tables as never, autoStart: false, now: () => (round === 0 ? NOW : new Date('2026-12-04T12:00:00.000Z')) })
    await watch.runOnce()
    expect(tables.agentSessions.keys()).toHaveLength(3)
    round = 1
    await watch.runOnce()
    // All three were last active on 2026-12-02; 2026-12-04 is more than 48h later.
    expect(tables.agentSessions.size()).toBe(0)
  })

  it('calls the error sink for agent-status-ssh and never for hermes-ssh', async () => {
    const tables = memTables()
    const seen: string[] = []
    const agent = {
      id: 'agent-gmk',
      kind: 'agent-status-ssh' as const,
      listJobs: async () => [],
      fetchRuns: async () => ({ runs: [], cursor: { token: 'r' } }),
      fetchErrorEntries: async () => ({ entries: [{ sourceId: 'agent-gmk', occurredAt: NOW.toISOString(), severity: 'critical' as const, message: 'm', raw: 'r' }], cursor: { token: 'e' } }),
      health: async (): Promise<SourceHealth> => ({ sourceId: 'agent-gmk', state: 'up', latencyMs: 1, checkedAt: NOW.toISOString(), message: null, consecutiveFailures: 0 }),
    }
    const hermes = {
      id: 'hermes-nas',
      kind: 'hermes-ssh' as const,
      listJobs: async () => [],
      fetchRuns: async () => ({ runs: [], cursor: { token: 'r' } }),
      fetchErrorEntries: async () => ({ entries: [{ sourceId: 'hermes-nas', occurredAt: NOW.toISOString(), severity: 'error' as const, message: 'm', raw: 'r' }], cursor: { token: 'e' } }),
      health: async (): Promise<SourceHealth> => ({ sourceId: 'hermes-nas', state: 'up', latencyMs: 1, checkedAt: NOW.toISOString(), message: null, consecutiveFailures: 0 }),
    }
    const watch = new FleetWatchService({ sources: [agent, hermes] as unknown as FleetSource[], tables: tables as never, autoStart: false, now: () => NOW })
    watch.setErrorSink((entries) => {
      for (const entry of entries) seen.push(entry.sourceId)
    })
    await watch.runOnce()
    expect(seen).toEqual(['agent-gmk'])
  })
})

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, out)
  else if (value !== null && typeof value === 'object') for (const item of Object.values(value)) collectStrings(item, out)
  return out
}

describe('degraded probe paths', () => {
  it('logs an unparseable body and reports down', async () => {
    const logs: string[] = []
    const source = new AgentStatusSshAdapter({ config: config(), run: async () => ({ code: 0, stdout: '{oops}', stderr: '' }), probeScript: 'x', now: () => NOW, log: (line) => logs.push(line) })
    expect((await source.health()).state).toBe('down')
    expect(logs.join(' ')).toContain('unparseable')
    expect(parseProbeReport('{oops}')).toBeNull()
  })

  it('survives a throwing spawn and reports down without throwing', async () => {
    const source = new AgentStatusSshAdapter({ config: config(), run: async () => { throw new Error('spawn ENOENT') }, probeScript: 'x', now: () => NOW })
    const health = await source.health()
    expect(health.state).toBe('down')
    expect(health.message).toContain('probe rc=1')
  })

  it('reports down when every engine data source is absent', async () => {
    const report = { schema: 1, machine: 'gmk', engines: { omo: { present: false }, opencode: { present: false }, zcode: { present: false } }, processScan: [] }
    const source = new AgentStatusSshAdapter({ config: config(), run: async () => ({ code: 0, stdout: JSON.stringify(report), stderr: '' }), probeScript: 'x', now: () => NOW })
    const health = await source.health()
    expect(health.state).toBe('down')
    expect(health.message).toContain('no engine data source')
  })

  it('a rejected session pull is logged and skipped by the watch', async () => {
    const cell = <T,>() => {
      const map = new Map<string, T>()
      return { get: (key: string) => map.get(key), put: async (key: string, value: T) => { map.set(key, value) }, keys: () => [...map.keys()], delete: async (key: string) => map.delete(key) }
    }
    const tables = { jobs: cell(), cursors: cell(), health: cell(), events: cell(), agentSessions: cell() }
    const source = {
      id: 'agent-gmk',
      kind: 'agent-status-ssh' as const,
      listJobs: async () => [],
      fetchRuns: async () => ({ runs: [], cursor: { token: 'r' } }),
      fetchErrorEntries: async () => ({ entries: [], cursor: { token: 'e' } }),
      health: async (): Promise<SourceHealth> => ({ sourceId: 'agent-gmk', state: 'up', latencyMs: 1, checkedAt: NOW.toISOString(), message: null, consecutiveFailures: 0 }),
      fetchSessions: async () => {
        throw new Error('boom')
      },
    }
    const watch = new FleetWatchService({ sources: [source as unknown as FleetSource], tables: tables as never, autoStart: false, now: () => NOW })
    const rounds = await watch.runOnce()
    expect(rounds[0]!.state).toBe('up')
  })
})

describe('the probe report parser', () => {
  it('refuses an empty or non-JSON body', () => {
    expect(parseProbeReport('')).toBeNull()
    expect(parseProbeReport('nope')).toBeNull()
    expect(parseProbeReport('{"engines":{}}')?.engines).toEqual({})
  })
})
