import { describe, expect, it } from 'vitest'
import {
  NOTE_LIMIT,
  PAGE_CAPS,
  PAGE_EVENT_LIMIT,
  errorSubjectKey,
  filterEvents,
  filterIssue,
  filterJob,
  filterPr,
  lastEventOf,
  recordOf,
  resolveCallText,
  segmentTruncated,
  sourcesOf,
  timelineOf,
} from '../packages/agent-cron-dashboard/src/ui/data.ts'
import { EVENT_LIMIT, SEGMENT_CAPS } from '../packages/agent-cron-dashboard/src/ui/p7-routes.ts'
import type { UiSnapshot } from '../packages/agent-cron-dashboard/src/ui/data.ts'

const filters = { platform: 'all', prState: 'all', issueState: 'all', level: 'all' }

const pr = (number: number, platform: 'github' | 'gitcode', state: 'open' | 'closed' | 'merged') => ({
  key: `${platform}/o/r/${String(number)}`,
  platform,
  repo: 'o/r',
  number,
  title: `pr ${String(number)}`,
  state,
  draft: false,
  mergeability: 'unknown',
  reviewDecision: 'none',
  checksRollup: 'none',
  lastSeenAt: '2026-12-01T10:00:00+08:00',
})

const issue = (number: number, platform: 'github' | 'gitcode', state: 'open' | 'closed') => ({
  key: `${platform}/o/r/${String(number)}`,
  platform,
  repo: 'o/r',
  number,
  title: `issue ${String(number)}`,
  state,
  labels: [],
  assignees: [],
  comments: 0,
  lastCommentBy: null,
  lastCommentAt: null,
  updatedAt: '2026-12-01T10:00:00+08:00',
})

const event = (at: string, subjectKey: string, level: 'high' | 'medium', index: number) => ({
  at,
  subjectKey,
  kind: 'error-record-opened',
  level,
  summary: `s${String(index)}`,
  index,
})

const SNAPSHOT: UiSnapshot = {
  at: '2026-12-04T12:00:00.000Z',
  community: { pr: [pr(1, 'github', 'open'), pr(2, 'gitcode', 'merged')], issue: [issue(3, 'github', 'open'), issue(4, 'gitcode', 'closed')] },
  fleet: { health: [], jobs: [] },
  ledger: [
    { recordId: 'rec-1', state: 'open', severity: 'error', count: 2, lastSeen: '2026-12-03T08:00:00+08:00', analysisState: 'pending' },
    { recordId: 'rec-2', state: 'verified-resolved', severity: 'warn', count: 1, lastSeen: '2026-12-02T08:00:00+08:00', analysisState: 'done' },
  ],
  events: [
    event('2026-12-03T08:00:00+08:00', 'error/rec-1', 'high', 1),
    event('2026-12-03T09:00:00+08:00', 'error/rec-1', 'medium', 2),
    event('2026-12-03T07:00:00+08:00', 'error/rec-2', 'high', 3),
    event('2026-12-03T06:00:00+08:00', 'github/o/r/1', 'high', 4),
  ],
  missing: [],
  truncated: false,
}

describe('the page caps mirror the route constants', () => {
  it('keeps PAGE_CAPS and PAGE_EVENT_LIMIT equal to SEGMENT_CAPS and EVENT_LIMIT', () => {
    expect(PAGE_CAPS).toEqual(SEGMENT_CAPS)
    expect(PAGE_EVENT_LIMIT).toBe(EVENT_LIMIT)
    expect(NOTE_LIMIT).toBe(200)
  })
})

describe('filters', () => {
  it('filters PRs by platform and state, and passes everything through on "all"', () => {
    expect(filterPr(SNAPSHOT.community.pr, filters)).toHaveLength(2)
    expect(filterPr(SNAPSHOT.community.pr, { ...filters, platform: 'github' })).toEqual([SNAPSHOT.community.pr[0]])
    expect(filterPr(SNAPSHOT.community.pr, { ...filters, prState: 'merged' })).toEqual([SNAPSHOT.community.pr[1]])
    expect(filterPr(SNAPSHOT.community.pr, { ...filters, platform: 'gitcode', prState: 'open' })).toHaveLength(0)
  })

  it('filters issues by platform and state', () => {
    expect(filterIssue(SNAPSHOT.community.issue, filters)).toHaveLength(2)
    expect(filterIssue(SNAPSHOT.community.issue, { ...filters, platform: 'gitcode' })).toEqual([SNAPSHOT.community.issue[1]])
    expect(filterIssue(SNAPSHOT.community.issue, { ...filters, issueState: 'open' })).toEqual([SNAPSHOT.community.issue[0]])
  })

  it('filters events by level only', () => {
    expect(filterEvents(SNAPSHOT.events, filters)).toHaveLength(4)
    expect(filterEvents(SNAPSHOT.events, { ...filters, level: 'medium' })).toHaveLength(1)
    expect(filterEvents(SNAPSHOT.events, { ...filters, level: 'high' })).toHaveLength(3)
  })

  it('filters jobs by source, last status and keyword, and lists the sources', () => {
    const jobs = [
      { sourceId: 'node-a-agent-status', jobId: 'omo', name: 'omo', schedule: null, lastRunAt: null, lastStatus: 'ok', greenStreak: 1, collectedAt: '2026-12-04T10:00:00+08:00' },
      { sourceId: 'node-b-cron', jobId: 'cron-1', name: 'nas backup', schedule: '0 3 * * *', lastRunAt: null, lastStatus: 'failed', greenStreak: 0, collectedAt: '2026-12-04T10:00:00+08:00' },
      { sourceId: 'node-b-cron', jobId: 'cron-2', name: 'never', schedule: null, lastRunAt: null, lastStatus: null, greenStreak: 0, collectedAt: '2026-12-04T10:00:00+08:00' },
    ]
    const none = { source: 'all', status: 'all', query: '' }
    expect(filterJob(jobs, none)).toHaveLength(3)
    expect(filterJob(jobs, { ...none, source: 'node-b-cron' })).toHaveLength(2)
    expect(filterJob(jobs, { ...none, status: 'failed' }).map((row) => row.jobId)).toEqual(['cron-1'])
    expect(filterJob(jobs, { ...none, status: 'none' }).map((row) => row.jobId)).toEqual(['cron-2'])
    expect(filterJob(jobs, { ...none, query: '  BACKUP ' }).map((row) => row.jobId)).toEqual(['cron-1'])
    expect(filterJob(jobs, { ...none, query: 'cron-2' }).map((row) => row.jobId)).toEqual(['cron-2'])
    expect(sourcesOf(jobs)).toEqual(['node-a-agent-status', 'node-b-cron'])
  })
})

describe('the timeline join key', () => {
  it('joins on error/<recordId> and returns the newest first', () => {
    expect(errorSubjectKey('rec-1')).toBe('error/rec-1')
    expect(timelineOf(SNAPSHOT, 'rec-1').map((row) => row.index)).toEqual([2, 1])
    expect(timelineOf(SNAPSHOT, 'rec-2')).toHaveLength(1)
  })

  it('returns a visible empty list when nothing matches or the snapshot is absent', () => {
    expect(timelineOf(SNAPSHOT, 'rec-missing')).toEqual([])
    expect(timelineOf(null, 'rec-1')).toEqual([])
  })

  it('finds the newest community event by the row key, and null when absent', () => {
    expect(lastEventOf(SNAPSHOT, 'github/o/r/1')?.index).toBe(4)
    expect(lastEventOf(SNAPSHOT, 'gitcode/o/r/2')).toBeNull()
    expect(lastEventOf(null, 'github/o/r/1')).toBeNull()
  })
})

describe('segment marks and drawer lookup', () => {
  it('marks a segment only at its cap', () => {
    expect(segmentTruncated(499, 500)).toBe(false)
    expect(segmentTruncated(500, 500)).toBe(true)
  })

  it('finds the open record, or null when it left the snapshot', () => {
    expect(recordOf(SNAPSHOT, 'rec-2')?.analysisState).toBe('done')
    expect(recordOf(SNAPSHOT, 'rec-missing')).toBeNull()
    expect(recordOf(SNAPSHOT, null)).toBeNull()
    expect(recordOf(null, 'rec-1')).toBeNull()
  })
})

describe('the resolve call text', () => {
  it('is the tool name plus the exact JSON argument', () => {
    expect(resolveCallText('rec-1', 'fix-applied', 'ok')).toBe('workbench_resolve {"recordId":"rec-1","action":"fix-applied","note":"ok"}')
    expect(JSON.parse(resolveCallText('rec-2', 'wontfix', 'no').slice('workbench_resolve '.length))).toEqual({ recordId: 'rec-2', action: 'wontfix', note: 'no' })
  })

  it('clips the note at 200 characters', () => {
    const text = resolveCallText('rec-1', 'reopen', 'n'.repeat(260))
    const parsed = JSON.parse(text.slice('workbench_resolve '.length)) as { note: string }
    expect(parsed.note).toHaveLength(NOTE_LIMIT)
  })
})
