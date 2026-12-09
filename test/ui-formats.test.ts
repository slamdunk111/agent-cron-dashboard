import { describe, expect, it } from 'vitest'
import {
  analysisKey,
  badgeTone,
  ciKey,
  formatAgo,
  formatClock,
  formatTime,
  platformLabel,
  prStateKey,
  repoLabel,
  rowUrl,
  scheduleText,
  stateKey,
  streakLabel,
  summarizeList,
} from '../packages/agent-cron-dashboard/src/ui/formats.ts'

describe('time formatting', () => {
  it('renders instants in Beijing time whatever the host clock says', () => {
    // 12:34:56Z is 20:34:56 in UTC+8; the old slice showed the raw UTC text.
    expect(formatTime('2026-12-04T12:34:56.000Z')).toBe('2026-12-04 20:34')
    expect(formatTime(null)).toBe('—')
    expect(formatTime('2026-12-04')).toBe('—')
  })

  it('crosses the date boundary when the offset pushes past midnight', () => {
    expect(formatTime('2026-12-08T17:30:00.000Z')).toBe('2026-12-09 01:30')
    expect(formatClock('2026-12-08T17:30:07.000Z')).toBe('01:30:07')
  })

  it('says how old an instant is in words', () => {
    const now = Date.parse('2026-12-08T12:00:00.000Z')
    expect(formatAgo('2026-12-08T11:59:40.000Z', now)).toBe('刚刚')
    expect(formatAgo('2026-12-08T11:40:00.000Z', now)).toBe('20 分钟前')
    expect(formatAgo('2026-12-08T06:00:00.000Z', now)).toBe('6 小时前')
    expect(formatAgo(null, now)).toBe('—')
  })
})

describe('row labels', () => {
  it('labels a repo row as repo#number', () => {
    expect(repoLabel('o/r', 12)).toBe('o/r#12')
  })

  it('builds a deep link per platform and record kind', () => {
    expect(rowUrl('github', 'o/r', 7, 'pull')).toBe('https://github.com/o/r/pull/7')
    expect(rowUrl('gitcode', 'o/r', 7, 'issue')).toBe('https://gitcode.com/o/r/issues/7')
  })

  it('labels the two platforms and falls back to an upper-cased prefix', () => {
    expect(platformLabel('github')).toBe('GH')
    expect(platformLabel('gitcode')).toBe('GC')
    expect(platformLabel('linear')).toBe('LI')
  })

  it('prints the green streak in words and joins bounded lists', () => {
    expect(streakLabel(4)).toBe('连续 4 次成功')
    expect(streakLabel(0)).toBe('无连续成功')
    expect(summarizeList([])).toBe('—')
    expect(summarizeList(['a', 'b'])).toBe('a, b')
    expect(summarizeList(['a', 'b', 'c', 'd'], 3)).toBe('a, b, c +1')
  })
})

describe('schedule translation', () => {
  it('turns the hermes cron shapes into one sentence', () => {
    expect(scheduleText('15 8,14 * * *')).toBe('每天 08:15、14:15')
    expect(scheduleText('20 7-21 * * *')).toBe('每天 07–21 点每小时第 20 分')
    expect(scheduleText('*/10 * * * *')).toBe('每 10 分钟')
    expect(scheduleText('5 * * * *')).toBe('每天 每小时第 05 分')
    expect(scheduleText(null)).toBeNull()
    expect(scheduleText('')).toBeNull()
  })

  it('echoes what it cannot parse instead of inventing a reading', () => {
    // day-of-week wins when both day fields are set (cron's own rule).
    expect(scheduleText('0 9 1 * 3')).toBe('每周三 09:00')
    expect(scheduleText('30 9 * * 1')).toBe('每周一 09:30')
    expect(scheduleText('35,55 7-21 * * *')).toBe('每天 07–21 点每小时第 35、55 分')
    expect(scheduleText('every 60m')).toBe('每 60 分钟')
    expect(scheduleText('0 9 1 * *')).toBe('每月 1 日 09:00')
    expect(scheduleText('not a cron')).toBe('not a cron')
  })
})

describe('state words', () => {
  it('separates 待合入 from 草稿中', () => {
    expect(prStateKey('open', false)).toBe('pr.statePendingMerge')
    expect(prStateKey('open', true)).toBe('pr.stateDraft')
    expect(prStateKey('merged', false)).toBe('state.merged')
  })

  it('never labels CI as a platform shrug', () => {
    expect(ciKey('none', 'none')).toBe('ci.unconfigured')
    expect(ciKey('none', 'command')).toBe('ci.notRun')
    expect(ciKey('success', 'platform')).toBe('ci.success')
  })
})

describe('badge tones and locale keys', () => {
  it('maps every bucket', () => {
    expect(badgeTone('verified-resolved')).toBe('ok')
    expect(badgeTone('up')).toBe('ok')
    expect(badgeTone('success')).toBe('ok')
    expect(badgeTone('fix-applied')).toBe('ok')
    expect(badgeTone('open')).toBe('bad')
    expect(badgeTone('reopened')).toBe('bad')
    expect(badgeTone('failed')).toBe('bad')
    expect(badgeTone('down')).toBe('bad')
    expect(badgeTone('analyzed')).toBe('warn')
    expect(badgeTone('pending')).toBe('warn')
    expect(badgeTone('running')).toBe('warn')
    expect(badgeTone('closed-wontfix')).toBe('muted')
  })

  it('builds the state and analysis keys', () => {
    expect(stateKey('open')).toBe('state.open')
    expect(analysisKey('done')).toBe('analysis.done')
  })
})
