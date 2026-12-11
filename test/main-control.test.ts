import { describe, expect, it } from 'vitest'
import type { AgentCollabRecord } from '../contracts/records.ts'
import { collabIsMainControl, type CollabRow } from '../packages/agent-cron-dashboard/src/ui/data.ts'

/** One lead row, filled to the shape the board actually receives. */
function row(extra: Partial<AgentCollabRecord>): CollabRow {
  return {
    sourceId: 'node-a-agent-status',
    machine: 'node-a',
    leadId: 'lead-x',
    leadTitle: null,
    leadModel: null,
    leadState: 'paused',
    leadCwd: '/mnt/data2t/migrated/dev/dsh-dev',
    leadStartedAt: null,
    leadOrigin: 'interactive',
    leadFirstPrompt: null,
    leadLastSay: null,
    leadLastActivityAt: '2026-12-09T16:14:00.401Z',
    waitingChildren: null,
    waitingBackground: null,
    waitingHuman: null,
    workers: [],
    truncated: false,
    ...extra,
  } as unknown as CollabRow
}

describe('which sessions count as a 主控', () => {
  // 这三个是用户 2026-12-11 在 node-a 上撞到的「主控 4 / 主控 5」：都不是主控，
  // 只是他在同一台机器上顺手开的会话。
  it('does not promote an npm-release side chat opened by hand', () => {
    expect(collabIsMainControl(row({
      leadTitle: '查看历史会话，之前遗留了任务，要做npm发布，我拿到了token',
      leadCwd: '/mnt/data2t/migrated/dev/dsh-dev',
    }))).toBe(false)
  })

  it('does not promote a latency probe session', () => {
    expect(collabIsMainControl(row({
      leadTitle: 'Think very carefully and at length about the following',
      leadCwd: '/home/user/tmp/tlg-eb',
      leadState: 'done',
    }))).toBe(false)
  })

  it('does not promote a chat that only reads a nas path', () => {
    expect(collabIsMainControl(row({
      leadTitle: '读 /mnt/nas/2026-12-07-halogen替换-qw',
      leadCwd: '/home/user',
      leadState: 'waiting_human',
    }))).toBe(false)
  })

  // 真正的三个 OMO 主控必须留住：交接卡起的、下批提示词起的、以及仓里真落了 .omo 的。
  it('keeps a lead started from a 交接卡', () => {
    expect(collabIsMainControl(row({
      leadTitle: '- 交接卡：~/project/report/M12-triton-',
      leadCwd: '/mnt/data2t/migrated/dev/fmm-opencode-work-utcov',
      leadState: 'done',
    }))).toBe(true)
  })

  it('keeps a lead started from 下批启动提示词', () => {
    expect(collabIsMainControl(row({
      leadTitle: 'M-W131-下批启动提示词-2026-12-09.md 【omo 主控启动令】',
      leadCwd: '/mnt/data2t/migrated/dev/fmm-opencode-work',
      leadState: 'waiting_background',
    }))).toBe(true)
  })

  it('keeps a lead whose cwd actually carries a batch digest', () => {
    expect(collabIsMainControl(row({
      leadTitle: '修一下这个',
      leadCwd: '/mnt/data2t/migrated/dev/hindsight-infra',
      leadDigest: JSON.stringify({ batch: 'sp08-postmerge-check', steps: {} }),
    }))).toBe(true)
  })
})
