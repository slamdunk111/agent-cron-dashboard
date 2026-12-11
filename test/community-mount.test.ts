import { describe, expect, it, vi } from 'vitest'
import { ConfigValidationError, validateWorkbenchConfig } from '../contracts/config-validate.ts'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fetchGithubRunner } from '../packages/agent-cron-dashboard/src/community/github.ts'
import { createMemoryTables, makePrWatchService, watchKey, type WatchRef, type WatchSource, type WatchUpdate } from '../packages/agent-cron-dashboard/src/community/pr-watch.ts'
import type { ChangeRequestSnapshot } from '../packages/agent-cron-dashboard/src/community/contract-types.ts'

/**
 * The mount-level replay of fix plan A: a seeded watch set, one provider
 * update, and the snapshot landing in `workbench_snapshot_pr` (the surface the
 * board's community panel reads).
 */

function snapshotOfState(state: 'open' | 'closed' | 'merged', sha: string): ChangeRequestSnapshot {
  return {
    ref: { repository: { forge: 'github', host: 'github.com', owner: 'octocat', name: 'agent-cron-dashboard' }, number: 5 },
    url: 'https://github.com/octocat/agent-cron-dashboard/pull/5',
    title: 'fix: community mounts',
    state,
    draft: false,
    author: 'octocat',
    headBranch: 'work/fix-community-hermes',
    headSha: sha,
    baseBranch: 'main',
    additions: 10,
    deletions: 2,
    mergeability: 'mergeable',
    mergeReady: state === 'open',
    mergeMethods: ['merge', 'squash', 'rebase'],
    reviewDecision: 'none',
    checks: [],
    checksRollup: 'none',
    checksTruncated: false,
    unresolvedThreads: 0,
    updatedAt: '2026-12-08T10:00:00Z',
    closedAt: null,
  }
}

/** A scripted watch source: records subscriptions and hands tests the listener. */
function stubSource(updates: WatchUpdate[]): { source: WatchSource; listeners: Array<(update: WatchUpdate) => void>; disposed: string[] } {
  const listeners: Array<(update: WatchUpdate) => void> = []
  const disposed: string[] = []
  const source: WatchSource = {
    subscribe: (_ref, listener) => {
      listeners.push(listener)
      for (const update of updates) listener(update)
      return () => {
        disposed.push(_ref ? watchKey(_ref) : '')
      }
    },
  }
  return { source, listeners, disposed }
}

const REF: WatchRef = { platform: 'github', owner: 'octocat', repo: 'agent-cron-dashboard', number: 5 }

describe('p2 mount replay: seed → applyWatchSet → one update → snapshot_pr row', () => {
  it('writes the first observation into the pr table and the pair queue', async () => {
    const { prTable, cursors, prs } = createMemoryTables()
    const update: WatchUpdate = { key: watchKey(REF), fetchedAt: Date.parse('2026-12-08T10:05:00Z'), snapshot: snapshotOfState('open', 'abc123') }
    const { source } = stubSource([update])
    const watch = makePrWatchService({ prTable, cursors, sources: { github: source }, now: () => new Date(Date.parse('2026-12-08T10:05:00Z')), log: () => {} })
    const applied = watch.applyWatchSet([REF])
    expect(applied).toEqual({ added: 1, removed: 0 })
    expect(watch.size).toBe(1)
    await vi.waitFor(() => expect(prs.get(watchKey(REF))).toBeDefined())
    const row = prs.get(watchKey(REF))!
    expect(row).toMatchObject({ platform: 'github', owner: 'octocat', repo: 'agent-cron-dashboard', number: 5, state: 'open', headSha: 'abc123' })
    expect(row.firstSeenAt).toBe('2026-12-08T10:05:00.000Z')
    const queue = JSON.parse(cursors.get(`${watchKey(REF)}:queue`)!.token) as { pairs: unknown[]; pending: unknown }
    expect(queue.pairs).toHaveLength(1)
    expect(queue.pending).toBeNull()
    watch.dispose()
    expect(prs.get(watchKey(REF))).toBeDefined()
  })

  it('diffs a later update into a change pair and refreshes the row', async () => {
    const { prTable, cursors, prs } = createMemoryTables()
    const first: WatchUpdate = { key: watchKey(REF), fetchedAt: Date.parse('2026-12-08T10:05:00Z'), snapshot: snapshotOfState('open', 'abc123') }
    const second: WatchUpdate = { key: watchKey(REF), fetchedAt: Date.parse('2026-12-08T10:06:00Z'), snapshot: snapshotOfState('merged', 'def456') }
    const { source, listeners } = stubSource([first])
    const watch = makePrWatchService({ prTable, cursors, sources: { github: source }, now: () => new Date(Date.parse('2026-12-08T10:06:00Z')), log: () => {} })
    watch.applyWatchSet([REF])
    await vi.waitFor(() => expect(prs.get(watchKey(REF))?.state).toBe('open'))
    listeners[0]?.(second)
    await vi.waitFor(() => expect(prs.get(watchKey(REF))?.state).toBe('merged'))
    const queue = JSON.parse(cursors.get(`${watchKey(REF)}:queue`)!.token) as { pairs: Array<{ before: { state: string }; after: { state: string } }> }
    expect(queue.pairs).toHaveLength(2)
    expect(queue.pairs[1]).toMatchObject({ before: { state: 'open' }, after: { state: 'merged' } })
    watch.dispose()
  })

  it('applies a reseeded watch set: additions and removals are counted', () => {
    const { prTable, cursors } = createMemoryTables()
    const { source } = stubSource([])
    const watch = makePrWatchService({ prTable, cursors, sources: { github: source }, log: () => {} })
    expect(watch.applyWatchSet([REF])).toEqual({ added: 1, removed: 0 })
    const kept: WatchRef = { ...REF }
    const fresh: WatchRef = { platform: 'github', owner: 'tickstep', repo: 'cloudpan189-api', number: 8 }
    expect(watch.applyWatchSet([kept, fresh])).toEqual({ added: 1, removed: 0 })
    expect(watch.applyWatchSet([fresh])).toEqual({ added: 0, removed: 1 })
    expect(watch.size).toBe(1)
    watch.dispose()
  })

  it('names a missing platform source instead of watching nothing', () => {
    const { prTable, cursors } = createMemoryTables()
    const lines: string[] = []
    const watch = makePrWatchService({ prTable, cursors, sources: {}, log: (line) => lines.push(line) })
    const gitcodeRef: WatchRef = { platform: 'gitcode', owner: 'openJiuwen', repo: 'jiuwenswarm', number: 9722 }
    expect(watch.applyWatchSet([gitcodeRef])).toEqual({ added: 0, removed: 0 })
    expect(lines.some((line) => line.includes('no watch source for gitcode'))).toBe(true)
    watch.dispose()
  })
})

describe('fetchGithubRunner (fix plan R3: no gh CLI needed)', () => {
  it('sends the bearer token and returns the trimmed body', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = []
    vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit) => {
      calls.push({ url: String(url), init })
      return new Response(JSON.stringify({ ok: 1 }), { status: 200 })
    })
    const runner = fetchGithubRunner('ghp_test_token')
    const body = await runner('repos/octocat/agent-cron-dashboard/pulls/5')
    expect(body).toBe('{"ok":1}')
    expect(calls[0]?.url).toBe('https://api.github.com/repos/octocat/agent-cron-dashboard/pulls/5')
    const headers = calls[0]?.init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer ghp_test_token')
    expect(headers.Accept).toContain('application/vnd.github+json')
    vi.unstubAllGlobals()
  })

  it('works with no token: anonymous call, no Authorization header', async () => {
    const calls: Array<{ init: RequestInit }> = []
    vi.stubGlobal('fetch', async (_url: string | URL, init: RequestInit) => {
      calls.push({ init })
      return new Response('{"ok":1}', { status: 200 })
    })
    const body = await fetchGithubRunner()('repos/a/b/pulls/1')
    expect(body).toBe('{"ok":1}')
    const headers = calls[0]?.init.headers as Record<string, string>
    expect(headers.Authorization).toBeUndefined()
    expect(headers['User-Agent']).toBe('agent-cron-dashboard')
    vi.unstubAllGlobals()
  })

  it('is what the mount uses — no gh binary on a clean box', () => {
    const source = readFileSync(resolve(import.meta.dirname, '../packages/agent-cron-dashboard/src/index.ts'), 'utf8')
    expect(source).toContain('runner: fetchGithubRunner(token)')
    expect(source).not.toContain('token === undefined ? spawnGhApi')
  })

  it('throws HTTP <status> on a failure answer (failureOf maps it unchanged)', async () => {
    vi.stubGlobal('fetch', async () => new Response('{"message":"Bad credentials"}', { status: 401 }))
    const runner = fetchGithubRunner('ghp_stale_token')
    await expect(runner('repos/a/b/pulls/1')).rejects.toThrow(/^HTTP 401/)
    vi.unstubAllGlobals()
  })
})

describe('typed config additions (fix plan schema surface)', () => {
  it('accepts the node-b-cron executions source and the new watch keys', () => {
    const config = {
      withFleet: true,
      identities: [{ platform: 'github', username: 'octocat', tokenEnv: 'GITHUB_TOKEN' }],
      watch: { repos: ['https://github.com/octocat/agent-cron-dashboard'], prPollIntervalMs: 300000, seedIntervalMs: 900000 },
      fleet: [{
        id: 'node-b-cron',
        kind: 'hermes-ssh',
        ssh: { host: 'node-b', jobsJson: '/home/user/.hermes/cron/jobs.json', dbPath: '/home/user/.hermes/cron/executions.db', errorsLog: '/home/user/.hermes/logs/errors.log', layout: 'executions', sshOptions: ['StrictHostKeyChecking=accept-new', 'ConnectTimeout=15'] },
      }],
    }
    expect(() => validateWorkbenchConfig(config)).not.toThrow()
  })

  it('rejects layout=executions without ssh.dbPath (typed rule)', () => {
    const config = { fleet: [{ id: 'node-b-cron', kind: 'hermes-ssh', ssh: { host: 'node-b', layout: 'executions' } }] }
    expect(() => validateWorkbenchConfig(config)).toThrow(ConfigValidationError)
  })

  it('defaults the new watch keys (300000 poll, 900000 seed)', () => {
    const resolved = validateWorkbenchConfig({ identities: [], watch: { repos: [] } })
    expect(resolved.watch.prPollIntervalMs).toBe(300000)
    expect(resolved.watch.seedIntervalMs).toBe(900000)
  })

  it('still rejects the new ssh keys on agent-status-ssh sources', () => {
    const config = { fleet: [{ id: 'node-a', kind: 'agent-status-ssh', ssh: { host: 'node-a', layout: 'executions' } }] }
    expect(() => validateWorkbenchConfig(config)).toThrow(ConfigValidationError)
  })
})
