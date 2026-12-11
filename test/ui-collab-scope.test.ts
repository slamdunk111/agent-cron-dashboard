/**
 * The collab graph scope: what is running now, what is folded away.
 *
 * The two rules the board promises: `active` never draws an idle box, and a
 * childless repeat of the same `machine/title/cwd` collapses to the freshest
 * one — while a lead that owns workers is always its own box.
 */
import { describe, expect, it } from 'vitest'
import { collabIsActive, collabScoped, cwdTail, type CollabRow } from '../packages/agent-cron-dashboard/src/ui/data.ts'

function row(over: Partial<CollabRow> & { readonly leadId: string }): CollabRow {
  return {
    sourceId: 'agent-node-a',
    machine: 'node-a',
    leadTitle: 'session',
    leadModel: 'glm-5.3-flash',
    leadState: 'idle',
    leadCwd: '/home/user/dev/fmm',
    leadStartedAt: '2026-10-13T00:00:00.000Z',
    leadOrigin: null,
    leadFirstPrompt: null,
    leadLastSay: null,
    leadStageText: null,
    leadStageEvidence: null,
    leadDigest: null,
    leadLastUser: null,
    leadLastActivityAt: '2026-12-08T04:00:00.000Z',
    waitingChildren: null,
    waitingBackground: null,
    waitingHuman: null,
    truncated: false,
    workers: [],
    ...over,
  }
}

const worker = { taskId: 't1', name: 'ut-fix', category: 'edit', model: 'glm', status: 'running', depth: 1, startedAt: null, terminalAt: null, lastActivityAt: null }

describe('collabIsActive', () => {
  it('treats running and waiting leads as active', () => {
    expect(collabIsActive(row({ leadId: 'a', leadState: 'running' }))).toBe(true)
    expect(collabIsActive(row({ leadId: 'b', leadState: 'waiting_background' }))).toBe(true)
  })

  it('treats made-up states as active but the known dormant ones as idle', () => {
    for (const state of ['idle', 'done', 'completed', 'unknown']) {
      expect(collabIsActive(row({ leadId: 'x', leadState: state }))).toBe(false)
    }
    expect(collabIsActive(row({ leadId: 'y', leadState: 'held' }))).toBe(true)
  })

  it('counts a dormant lead with workers as active (the work is still on screen)', () => {
    expect(collabIsActive(row({ leadId: 'z', leadState: 'idle', workers: [worker] }))).toBe(true)
  })
})

describe('collabScoped', () => {
  it('hides idle rows under the active scope and names how many it hid', () => {
    const rows = [row({ leadId: 'run', leadState: 'running' }), row({ leadId: 'i1' }), row({ leadId: 'i2', leadCwd: '/elsewhere' })]
    const active = collabScoped(rows, 'active')
    expect(active.rows.map((entry) => entry.leadId)).toEqual(['run'])
    expect(active.hidden).toBe(2)
    expect(active.total).toBe(3)
  })

  it('keeps every row under the all scope', () => {
    const rows = [row({ leadId: 'run', leadState: 'running' }), row({ leadId: 'i1' })]
    const all = collabScoped(rows, 'all')
    expect(all.rows).toHaveLength(2)
    expect(all.hidden).toBe(0)
  })

  it('folds childless repeats of one directory+title into the freshest row', () => {
    const rows = [
      row({ leadId: 'old', leadLastActivityAt: '2026-10-13T00:00:00.000Z' }),
      row({ leadId: 'new', leadLastActivityAt: '2026-12-08T03:00:00.000Z' }),
      row({ leadId: 'mid', leadLastActivityAt: '2026-11-01T00:00:00.000Z' }),
    ]
    const slice = collabScoped(rows, 'all')
    expect(slice.rows.map((entry) => entry.leadId)).toEqual(['new'])
    expect(slice.merged).toBe(2)
  })

  it('never folds two leads that own workers, even in the same directory', () => {
    const rows = [
      row({ leadId: 'w1', leadState: 'waiting_background', workers: [worker] }),
      row({ leadId: 'w2', leadState: 'running', workers: [{ ...worker, taskId: 't2' }] }),
    ]
    const slice = collabScoped(rows, 'active')
    expect(slice.rows.map((entry) => entry.leadId)).toEqual(['w1', 'w2'])
    expect(slice.merged).toBe(0)
  })

  it('keeps two machines apart (same title, same path, different box)', () => {
    const rows = [row({ leadId: 'a', machine: 'node-a' }), row({ leadId: 'b', machine: 'node-b' })]
    expect(collabScoped(rows, 'all').rows).toHaveLength(2)
  })
})

describe('cwdTail', () => {
  it('keeps the last two segments', () => {
    expect(cwdTail('/home/user/dev/fmm-opencode-work-utcov')).toBe('dev/fmm-opencode-work-utcov')
  })

  it('answers empty for a missing directory', () => {
    expect(cwdTail(null)).toBe('')
    expect(cwdTail('/')).toBe('')
  })
})
