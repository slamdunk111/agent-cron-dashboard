import { describe, expect, it } from 'vitest'
import { STAGE_BUDGET_SEC, overBudgetMinutes } from '../packages/agent-cron-dashboard/client/page.ts'

// 2026-12-11 owner：超预算要告警，但不要乱杀无辜 —— 作战全景里把"跑超了"标出来就够了。
describe('overBudgetMinutes', () => {
  it('running 段超 5 分钟就报 5', () => {
    expect(overBudgetMinutes({ status: 'running', spentSec: STAGE_BUDGET_SEC + 5 * 60 })).toBe(5)
  })

  it('正好压在预算线上不算超', () => {
    expect(overBudgetMinutes({ status: 'running', spentSec: STAGE_BUDGET_SEC })).toBe(0)
  })

  it('已经收口的段不再报，历史超时只留在耗时里', () => {
    expect(overBudgetMinutes({ status: 'done', spentSec: STAGE_BUDGET_SEC * 4 })).toBe(0)
  })

  it('没有耗时数据就不猜', () => {
    expect(overBudgetMinutes({ status: 'running', spentSec: null })).toBe(0)
    expect(overBudgetMinutes({ status: 'running', spentSec: Number.NaN })).toBe(0)
  })

  it('预算可注入，便于按批改口径', () => {
    expect(overBudgetMinutes({ status: 'running', spentSec: 7200 }, 600)).toBe(110)
  })
})
