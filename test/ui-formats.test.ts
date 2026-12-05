import { describe, expect, it } from 'vitest'
import { analysisKey, badgeTone, formatTime, platformLabel, repoLabel, stateKey, streakLabel, summarizeList } from '../packages/agent-cron-dashboard/src/ui/formats.ts'

describe('time formatting', () => {
  it('formats an instant to minute precision, and degrades for null/short values', () => {
    expect(formatTime('2026-12-04T12:34:56.000Z')).toBe('2026-12-04 12:34')
    expect(formatTime(null)).toBe('—')
    expect(formatTime('2026-12-04')).toBe('—')
  })
})

describe('row labels', () => {
  it('labels a repo row as repo#number', () => {
    expect(repoLabel('o/r', 12)).toBe('o/r#12')
  })

  it('labels the two platforms and falls back to an upper-cased prefix', () => {
    expect(platformLabel('github')).toBe('GH')
    expect(platformLabel('gitcode')).toBe('GC')
    expect(platformLabel('linear')).toBe('LI')
  })

  it('prints the green streak and joins bounded lists', () => {
    expect(streakLabel(4)).toBe('4×')
    expect(summarizeList([])).toBe('—')
    expect(summarizeList(['a', 'b'])).toBe('a, b')
    expect(summarizeList(['a', 'b', 'c', 'd'], 3)).toBe('a, b, c +1')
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
