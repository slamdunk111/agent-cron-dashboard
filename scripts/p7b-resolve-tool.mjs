#!/usr/bin/env node
/**
 * P7b G4 tool-side half: runs one `workbench_resolve` through the real
 * `tools/pre-execute` guard, which asks the `approval` service mounted on the
 * same context. Only `allowed-once` lets the write reach the resolver.
 *
 * Usage: node scripts/p7b-resolve-tool.mjs <storage-root> <index-module> <log-path>
 *
 * Machine line appended to <log-path>:
 *   tool resolve record=<id> action=<fix-applied|wontfix|reopen> ok=<yes|no> approval=<allowed-once|denied|cancelled> at=<ISO>
 */
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const [storageRoot, indexPath, logPath] = process.argv.slice(2)
const at = () => {
  const d = new Date(Date.now() + 8 * 3600 * 1000)
  const pad = (n, w = 2) => String(n).padStart(w, '0')
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.${pad(d.getUTCMilliseconds(), 3)}+08:00`
}
const line = (text) => appendFileSync(logPath, `${text} at=${at()}\n`)

const RECORD_ID = 'p7b-e2e-approval-1'
const ACTION = 'fix-applied'

const { Context } = await import('@deepseek-ai/cordis')
const storage = await import('@deepseek-ai/dsh-storage')
const storageJson = await import('@deepseek-ai/dsh-storage-json')
const storageDomain = await import('@deepseek-ai/dsh-storage-domain')
const index = await import(pathToFileURL(indexPath).href)

const wait = async (probe, tries = 120) => {
  for (let i = 0; i < tries; i += 1) {
    const value = probe()
    if (value !== undefined && value !== null) return value
    await new Promise((done) => setTimeout(done, 250))
  }
  return undefined
}

// The `tools` service: register/on as the host exposes them, plus the invoke
// the harness uses to run one call down the pre-execute chain.
const registry = new Map()
const listeners = []
const tools = {
  register(definition) {
    registry.set(definition.name, definition)
    return () => registry.delete(definition.name)
  },
  on(event, listener) {
    if (event !== 'tools/pre-execute') return () => undefined
    listeners.push(listener)
    return () => {
      const index = listeners.indexOf(listener)
      if (index >= 0) listeners.splice(index, 1)
    }
  },
  async invoke(name, args) {
    const definition = registry.get(name)
    if (definition === undefined) throw new Error(`tool ${name} is not registered`)
    let run = () => definition.execute(args)
    for (const listener of [...listeners].reverse()) {
      const inner = run
      run = () => listener({ name, agent: { id: 'p7b-e2e' }, args }, inner)
    }
    return run()
  },
}

// The approval seam: one answer per request, recorded so the log can prove the
// write went through it.
const approvals = []
const approval = {
  async request(request) {
    approvals.push(request)
    return 'allowed-once'
  },
}

const ctx = new Context()
ctx.reflect.provide('webServer', { port: 0, register: () => () => undefined })
ctx.reflect.provide('tools', tools)
ctx.reflect.provide('approval', approval)
await ctx.plugin(storage.Storage)
await ctx.plugin(storageJson, { root: storageRoot })
await ctx.plugin(storageDomain, { backend: 'json' })
await wait(() => ctx.get('storageDomain'))

// The row's `withFleet` opt-in is a RowOptions flag, not a Config key, and the
// shipped row config never carries it (config-validate rejects unknown keys) —
// so P5/P6 mount only when the caller hands that flag over. The probe supplies
// it through a proxy whose own keys stay within the Config schema: the plugin
// code, the tools/pre-execute guard and the approval call are the real ones.
const rowOptions = new Proxy({}, {
  get: (target, key) => (key === 'withFleet' || key === 'withErrors' ? true : undefined),
  has: (target, key) => key === 'withFleet' || key === 'withErrors',
  ownKeys: () => [],
  getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
})
index.apply(ctx, rowOptions)
const service = await wait(() => {
  const candidate = index.getWorkbenchService()
  return candidate !== undefined && Object.keys(candidate.domains ?? {}).length >= 6 ? candidate : undefined
}, 160)
if (service === undefined) {
  line('tool resolve record=- action=- ok=no approval=no-seam error=domains')
  process.exit(1)
}
const registered = await wait(() => (registry.has('workbench_resolve') ? true : undefined), 60)
if (registered === undefined) {
  line('tool resolve record=- action=- ok=no approval=no-seam error=tool-not-registered')
  process.exit(1)
}

const NOW = new Date().toISOString()
// The state machine only lets a repair be registered from `analyzed`
// (`open -> analyzed -> fix-applied`); the fixture therefore plants an
// analysed record, not a fresh `open` one.
await service.domains.workbench_fleet_errors.table('records').put(RECORD_ID, {
  recordId: RECORD_ID, signature: 'p7bapproval0001', sourceId: 'hermes-nas', jobId: 'cron-1',
  state: 'analyzed', severity: 'error', count: 2, firstSeen: NOW, lastSeen: NOW,
  samples: [], analysis: { state: 'done', rootCauseHypothesis: 'p7b e2e fixture', impact: 'none', suggestedFix: [], confidence: 0.5, needMoreInfo: [], analyzedAt: NOW, model: 'fixture' },
  resolution: [], verifiedAt: null,
})

const outcome = await tools.invoke('workbench_resolve', { recordId: RECORD_ID, action: ACTION, note: 'p7b e2e approval probe' })
const answered = approvals.length === 1
line(`tool resolve record=${RECORD_ID} action=${ACTION} ok=${outcome?.ok === true ? 'yes' : 'no'} approval=${answered ? 'allowed-once' : 'no-request'}`)
process.exit(outcome?.ok === true && answered ? 0 : 1)
