#!/usr/bin/env node
// NOTE: the json backend's per-record unit only accepts path-safe keys
// (^[a-zA-Z0-9_-]+$), so the seed stores path-safe keys; the snapshot projects
// identifiers from the row values, never from the storage key.
/**
 * P7b E2E seed: opens the six workbench storage domains against the isolated
 * host storage root and plants one row per domain, so the real host E2E has
 * data the page can render (community rows, a job, a health card, an error
 * ledger record and its timeline event).
 *
 * Usage: node scripts/p7b-seed.mjs <storage-root> <index-module>
 *   storage-root  $DSH_HOME/storages of the isolated HOME
 *   index-module  build/packages/agent-cron-dashboard/index.js (the artefact the host loads)
 */
import { pathToFileURL } from 'node:url'

const [storageRoot, indexPath] = process.argv.slice(2)
const MODULE = pathToFileURL(indexPath).href

const ESCAPE = {
  instant: { ':': 'c', '+': 'd', '.': 'D', '-': 'F' },
  subject: { '/': 'S', '.': 'T', '-': 'U' },
  kind: { '-': 'M' },
}
const escape = (value, table) => [...value].map((char) => table[char] ?? char).join('')
/** The storage key form `encodeEventKey` writes (markers W/V/X). */
const eventKey = (instant, subject, kind, index) =>
  `${escape(instant, ESCAPE.instant)}W${escape(subject, ESCAPE.subject)}V${escape(kind, ESCAPE.kind)}X${String(index)}`

const NOW = '2026-12-04T15:00:00Z'
const RECORD_ID = 'hermes-nas-0df790358866'
const SUBJECT = `error/${RECORD_ID}`

const pr = {
  platform: 'github', owner: 'slamdunk111', repo: 'agent-cron-dashboard', number: 1,
  title: 'P7b workbench page', state: 'open', draft: false, mergeability: 'mergeable',
  reviewDecision: 'review-required', checksRollup: 'success', headSha: '9e6f492',
  updatedAt: NOW, firstSeenAt: NOW, lastSeenAt: NOW, events: [],
}
const issue = {
  platform: 'gitcode', owner: 'slamdunk111', repo: 'agent-cron-dashboard', number: 7,
  title: 'ledger 抽屉缺 samples 时如何显示', state: 'open', labels: ['ui', 'P7b'], assignees: ['slamdunk111'],
  comments: 2, updatedAt: NOW, lastCommentBy: 'slamdunk111', lastCommentAt: NOW,
  firstSeenAt: NOW, lastSeenAt: NOW, events: [],
}
const job = {
  sourceId: 'hermes-nas', jobId: 'cron-1', name: 'nightly-sync', schedule: '0 2 * * *', script: null,
  lastRunAt: null, lastStatus: null, greenStreak: 0, collectedAt: NOW,
}
const health = {
  sourceId: 'hermes-nas', state: 'up', latencyMs: 42, checkedAt: NOW, message: null, consecutiveFailures: 0,
}
const record = {
  recordId: RECORD_ID, signature: '0df790358866aabb', sourceId: 'hermes-nas', jobId: 'cron-1',
  state: 'open', severity: 'error', count: 3, firstSeen: '2026-12-04T10:00:00Z', lastSeen: NOW,
  samples: [{ occurredAt: NOW, severity: 'error', message: 'token=secret boom' }],
  analysis: { state: 'pending', rootCauseHypothesis: null, impact: null, suggestedFix: [], confidence: null, needMoreInfo: [], analyzedAt: null, model: null },
  resolution: [], verifiedAt: null,
}
const event = {
  level: 'high', kind: 'error-record-opened', subject: { scope: 'fleet', key: SUBJECT, label: 'nightly-sync failure', sourceId: 'hermes-nas' },
  summary: 'error record opened: nightly-sync failed 3 times',
  evidence: [{ field: 'state', before: null, after: 'open' }], at: NOW,
}

const { Context } = await import('@deepseek-ai/cordis')
const storage = await import('@deepseek-ai/dsh-storage')
const storageJson = await import('@deepseek-ai/dsh-storage-json')
const storageDomain = await import('@deepseek-ai/dsh-storage-domain')
const index = await import(MODULE)

const wait = async (probe, tries = 80) => {
  for (let i = 0; i < tries; i += 1) {
    const value = probe()
    if (value !== undefined && value !== null) return value
    await new Promise((done) => setTimeout(done, 250))
  }
  return undefined
}

const ctx = new Context()
ctx.reflect.provide('webServer', { port: 0, register: () => () => undefined })
await ctx.plugin(storage.Storage)
await ctx.plugin(storageJson, { root: storageRoot })
await ctx.plugin(storageDomain, { backend: 'json' })
await wait(() => ctx.get('storageDomain'))

index.apply(ctx, {})
const service = await wait(() => {
  const candidate = index.getWorkbenchService()
  return candidate !== undefined && Object.keys(candidate.domains ?? {}).length >= 6 ? candidate : undefined
}, 160)
if (service === undefined) {
  const late = index.getWorkbenchService()
  console.error('seed: the workbench domains never opened', late?.domainError ?? '-', Object.keys(late?.domains ?? {}).join(','))
  process.exit(1)
}
const domains = service.domains
await domains.workbench_snapshot_pr.table('snapshots').put('github-slamdunk111-agent-cron-dashboard-1', pr)
await domains.workbench_snapshot_issue.table('snapshots').put('gitcode-slamdunk111-agent-cron-dashboard-7', issue)
await domains.workbench_fleet_jobs.table('jobs').put('hermes-nas-cron-1', job)
await domains.workbench_fleet_health.table('health').put('hermes-nas', health)
await domains.workbench_fleet_errors.table('records').put(RECORD_ID, record)
await domains.workbench_events.table('events').put(eventKey(NOW, SUBJECT, event.kind, 1), event)
for (const domain of Object.values(domains)) {
  if (typeof domain.close === 'function') await domain.close()
}
console.log(`seed: rows planted under ${storageRoot} (pr=1 issue=1 job=1 health=1 ledger=1 events=1)`)
process.exit(0)
