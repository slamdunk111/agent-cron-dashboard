import { describe, expect, it } from 'vitest'
import { campaignOf } from '../packages/agent-cron-dashboard/client/page.ts'
import type { UiSnapshot } from '../packages/agent-cron-dashboard/src/ui/p7-routes.ts'
import type { CampaignRow } from '../packages/agent-cron-dashboard/src/ui/data.ts'

/**
 * The 作战全景 lanes are ordered by name only. The order used to be a hardcoded
 * list of the author's hosts, which both leaked them and made the ordering
 * meaningless on any other machine.
 */
const h = (tag: string, props?: Record<string, unknown> | null, ...children: unknown[]) => ({
  tag, props: props ?? {}, children,
})

const tr = (key: string): string => (key === 'campaign.machine' ? '机器：{machine}' : key)

function row(machine: string, batch: string, updatedAt: string): CampaignRow {
  return {
    sourceId: `${machine}-agent-status`,
    machine,
    batch,
    file: `plans/${batch}.md`,
    current: 'plan',
    updatedAt,
    ageHours: 1,
    rows: 3,
    stages: [{
      id: 'plan',
      label: '开单',
      status: 'done',
      rows: 3,
      rounds: 1,
      p0: 0,
      p1: 0,
      p2: 0,
      p3: 0,
      executors: [],
      at: null,
      spentSec: null,
      evidence: null,
      ownerGo: false,
    }],
    revise: [],
    prs: [],
  }
}

function snapshotOf(campaign: CampaignRow[]): UiSnapshot {
  return {
    campaign,
    collab: [],
    agents: [],
    fleet: { health: [], jobs: [] },
    ledger: [],
    events: [],
    missing: [],
    truncated: false,
  } as unknown as UiSnapshot
}

/** Depth-first text of the rendered tree, in render order. */
function texts(node: unknown): string[] {
  if (node === null || node === undefined || node === false) return []
  if (typeof node === 'string' || typeof node === 'number') return [String(node)]
  if (Array.isArray(node)) return node.flatMap((child) => texts(child))
  const shaped = node as { children?: unknown[] }
  return (shaped.children ?? []).flatMap((child) => texts(child))
}

describe('作战全景 lane order', () => {
  it('sorts lanes by machine name, whatever the machines are called', () => {
    const order = ['zulu', 'alpha', 'mike']
    const rendered = texts(campaignOf(h as never, snapshotOf(order.map((name) => row(name, `b-${name}`, `2026-12-12T0${String(order.indexOf(name))}:00:00.000Z`))), tr))
    const positions = ['alpha', 'mike', 'zulu'].map((name) => rendered.join(' ').indexOf(`机器：${name}`))
    expect(positions.every((position) => position >= 0)).toBe(true)
    expect(positions).toEqual([...positions].sort((left, right) => left - right))
  })

  it('keeps a machine that only has sessions, not a ledger', () => {
    const snapshot = snapshotOf([row('alpha', 'b1', '2026-12-12T01:00:00.000Z')])
    ;(snapshot as unknown as { collab: unknown[] }).collab = [
      {
        sourceId: 'beta-agent-status',
        machine: 'beta',
        leadId: 'lead-1',
        leadTitle: 'OMO 主控：b1',
        leadModel: 'glm-5.3-flash',
        leadState: 'running',
        leadCwd: '/tmp/proj',
        leadStartedAt: '2026-12-12T00:30:00.000Z',
        leadOrigin: 'interactive',
        leadFirstPrompt: 'go',
        leadLastSay: null,
        leadLastActivityAt: '2026-12-12T00:40:00.000Z',
        waitingChildren: 0,
        waitingBackground: 0,
        waitingHuman: 0,
        workers: [],
        truncated: false,
      },
    ]
    const rendered = texts(campaignOf(h as never, snapshot, tr)).join(' ')
    expect(rendered).toContain('机器：alpha')
    expect(rendered).toContain('beta')
  })
})
