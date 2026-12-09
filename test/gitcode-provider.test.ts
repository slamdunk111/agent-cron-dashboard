/**
 * The GitCode PR source: payload projection, failure mapping and the poll loop.
 *
 * The measured API shape is the contract here: `mergeable` + `mergeable_state`
 * decide mergeability, there is no reviews/check-runs endpoint (so `none` is a
 * reading, not a hole), and a 401 must stop the loop instead of hammering it.
 */
import { describe, expect, it } from 'vitest'
import {
  GitcodeProvider,
  fetchGitcode,
  gitcodeKey,
  snapshotOfGitcode,
  type GitcodeRunner,
} from '../packages/agent-cron-dashboard/src/community/gitcode.ts'
import type { WatchRef, WatchUpdate } from '../packages/agent-cron-dashboard/src/community/pr-watch.ts'

const REF: WatchRef = { platform: 'gitcode', owner: 'Ascend-SACT', repo: 'fmm', number: 1182 }

const PULL = {
  number: 1182,
  state: 'open',
  draft: false,
  title: 'test: wave-b',
  html_url: 'https://gitcode.com/Ascend-SACT/fmm/pulls/1182',
  merged_at: '',
  updated_at: '2026-12-08T13:13:42+00:00',
  closed_at: null,
  user: { login: 'nawenyu139' },
  head: { ref: 'work/ci-fix', sha: 'bd97b12' },
  base: { ref: 'main' },
  mergeable: true,
  mergeable_state: { state: true, conflict_passed: true },
}

const runnerOf = (text: string): GitcodeRunner => async () => text
const failingRunner = (message: string): GitcodeRunner => async () => {
  throw new Error(message)
}

describe('snapshotOfGitcode', () => {
  it('maps an open mergeable pull, with review/CI honestly recorded as none', () => {
    const { snapshot } = snapshotOfGitcode(REF, PULL)
    expect(snapshot.state).toBe('open')
    expect(snapshot.draft).toBe(false)
    expect(snapshot.mergeability).toBe('mergeable')
    expect(snapshot.mergeReady).toBe(true)
    expect(snapshot.reviewDecision).toBe('none')
    expect(snapshot.checksRollup).toBe('none')
    expect(snapshot.checks).toEqual([])
    expect(snapshot.headSha).toBe('bd97b12')
    expect(snapshot.author).toBe('nawenyu139')
  })

  it('treats merged_at as the merged state and refuses mergeReady', () => {
    const { snapshot } = snapshotOfGitcode(REF, { ...PULL, state: 'closed', merged_at: '2026-12-08T14:00:00Z' })
    expect(snapshot.state).toBe('merged')
    expect(snapshot.mergeReady).toBe(false)
  })

  it('reads a failed conflict gate as conflicting', () => {
    const { snapshot } = snapshotOfGitcode(REF, { ...PULL, mergeable: false, mergeable_state: { state: false, conflict_passed: false } })
    expect(snapshot.mergeability).toBe('conflicting')
    expect(snapshot.mergeReady).toBe(false)
  })

  it('keeps draft pulls out of mergeReady', () => {
    const { snapshot } = snapshotOfGitcode(REF, { ...PULL, draft: true })
    expect(snapshot.draft).toBe(true)
    expect(snapshot.mergeReady).toBe(false)
  })
})

describe('fetchGitcode', () => {
  it('returns the snapshot on a 200 body', async () => {
    const result = await fetchGitcode(REF, runnerOf(JSON.stringify(PULL)))
    expect('snapshot' in result && result.snapshot.title).toBe('test: wave-b')
  })

  it('maps 401 to unauthenticated and 404 to not-found', async () => {
    const unauthorized = await fetchGitcode(REF, failingRunner('HTTP 401: token not found'))
    expect(unauthorized).toEqual({ code: 'unauthenticated', message: 'HTTP 401: token not found' })
    const missing = await fetchGitcode(REF, failingRunner('HTTP 404: not found'))
    expect('code' in missing && missing.code).toBe('not-found')
  })

  it('names a non-JSON body instead of throwing', async () => {
    const result = await fetchGitcode(REF, runnerOf('<html>'))
    expect('code' in result && result.code).toBe('unavailable')
  })
})

describe('GitcodeProvider', () => {
  it('emits one reading per poll and stops after merged', async () => {
    const updates: WatchUpdate[] = []
    const provider = new GitcodeProvider({
      runner: runnerOf(JSON.stringify({ ...PULL, state: 'closed', merged_at: '2026-12-08T14:00:00Z' })),
      intervalMs: 5,
      log: () => {},
    })
    const dispose = provider.subscribe(REF, (update) => updates.push(update))
    await new Promise((resolveWait) => setTimeout(resolveWait, 40))
    dispose()
    expect(updates.length).toBe(1)
    expect(updates[0]?.key).toBe(gitcodeKey(REF))
    expect(updates[0]?.snapshot?.state).toBe('merged')
    expect(provider.watched).toBe(0)
  })

  it('reports a failure and keeps the loop alive for a retryable status', async () => {
    const updates: WatchUpdate[] = []
    const provider = new GitcodeProvider({ runner: failingRunner('HTTP 502: bad gateway'), intervalMs: 5, log: () => {} })
    const dispose = provider.subscribe(REF, (update) => updates.push(update))
    await new Promise((resolveWait) => setTimeout(resolveWait, 60))
    dispose()
    expect(updates.length).toBeGreaterThan(0)
    expect(updates[0]?.failure?.code).toBe('unavailable')
  })

  it('stops polling after an authentication failure', async () => {
    const updates: WatchUpdate[] = []
    const provider = new GitcodeProvider({ runner: failingRunner('HTTP 401: token not found'), intervalMs: 5, log: () => {} })
    const dispose = provider.subscribe(REF, (update) => updates.push(update))
    await new Promise((resolveWait) => setTimeout(resolveWait, 40))
    dispose()
    expect(updates.length).toBe(1)
    expect(updates[0]?.failure?.code).toBe('unauthenticated')
  })
})
