/**
 * `watch.ci` — the per-repo CI declaration (CI 列可配置).
 *
 * The measured facts these tests pin: lookup accepts both key forms, GitCode
 * without a command reads `no-endpoint` (its API has no checks endpoint),
 * GitHub defaults to `platform`, a command maps exit 0 → success and anything
 * else → failure, one head sha is read once, and a `platform` repo passes the
 * snapshot through untouched.
 */
import { describe, expect, it } from 'vitest'
import { ciModeOf, ciSpecOf, makeCiRunner, withCommandCi, type CiSpec } from '../packages/agent-cron-dashboard/src/community/ci.ts'
import type { WatchRef, WatchSource, WatchUpdate } from '../packages/agent-cron-dashboard/src/community/pr-watch.ts'

const REF: WatchRef = { platform: 'gitcode', owner: 'acme', repo: 'fmm', number: 12 }
const GITHUB: WatchRef = { platform: 'github', owner: 'acme', repo: 'fmm', number: 12 }

const UPDATE: WatchUpdate = {
  key: 'gitcode/acme/fmm/12',
  fetchedAt: 0,
  snapshot: {
    state: 'open',
    draft: false,
    headSha: 'abc123',
    headBranch: 'feat/x',
    mergeability: 'mergeable',
    reviewDecision: 'none',
    checksRollup: 'none',
    updatedAt: '2026-12-09T00:00:00.000Z',
  },
}

/** A source that answers exactly one update per subscriber. */
function sourceOf(update: WatchUpdate): WatchSource {
  return {
    subscribe(_ref, listener) {
      listener(update)
      return () => undefined
    },
  }
}

describe('ciSpecOf / ciModeOf', () => {
  const plan: Record<string, CiSpec> = {
    'acme/fmm': { kind: 'command', command: 'make ci', timeoutMs: 1000 },
    'github/acme/thermo': { kind: 'platform' },
  }

  it('reads both the short and the platform-qualified key', () => {
    expect(ciSpecOf(plan, REF)?.command).toBe('make ci')
    expect(ciSpecOf(plan, { platform: 'github', owner: 'acme', repo: 'thermo' })?.kind).toBe('platform')
    expect(ciSpecOf(plan, { platform: 'github', owner: 'acme', repo: 'other' })).toBeUndefined()
    expect(ciSpecOf(undefined, REF)).toBeUndefined()
  })

  it('names the mode honestly per platform', () => {
    expect(ciModeOf(plan, REF)).toBe('command')
    expect(ciModeOf(undefined, GITHUB)).toBe('platform')
    // GitCode's api/v5 has no checks endpoint: "platform" there would be a lie.
    expect(ciModeOf(undefined, REF)).toBe('no-endpoint')
    expect(ciModeOf({ 'acme/fmm': { kind: 'platform', timeoutMs: 1000 } }, REF)).toBe('no-endpoint')
  })
})

describe('makeCiRunner', () => {
  it('maps the exit code onto a status', async () => {
    const lines: string[] = []
    const runner = makeCiRunner({ log: (line) => lines.push(line), cacheMs: 0 })
    const ok = await runner.read({ kind: 'command', command: 'echo build-ok; exit 0', timeoutMs: 5000 }, REF, { sha: 'a1' })
    expect(ok?.status).toBe('success')
    expect(ok?.detail).toContain('build-ok')
    const bad = await runner.read({ kind: 'command', command: 'echo boom >&2; exit 3', timeoutMs: 5000 }, REF, { sha: 'a2' })
    expect(bad?.status).toBe('failure')
    expect(bad?.detail).toContain('rc=3')
    expect(lines).toHaveLength(2)
  })

  it('runs the command in the repo dir and passes the PR through the environment', async () => {
    const runner = makeCiRunner({ cacheMs: 0 })
    const run = await runner.read(
      { kind: 'command', command: 'printf "%s %s %s" "$WB_REPO" "$WB_PR" "$WB_SHA"', cwd: '/tmp', timeoutMs: 5000 },
      REF,
      { sha: 'deadbeef' },
    )
    expect(run?.status).toBe('success')
    expect(run?.detail).toContain('acme/fmm 12 deadbeef')
  })

  it('reads one head sha once', async () => {
    let runs = 0
    const runner = makeCiRunner({ cacheMs: 60000, log: () => { runs += 1 } })
    const spec: CiSpec = { kind: 'command', command: 'true', timeoutMs: 5000 }
    await runner.read(spec, REF, { sha: 'same' })
    await runner.read(spec, REF, { sha: 'same' })
    expect(runs).toBe(1)
    await runner.read(spec, REF, { sha: 'other' })
    expect(runs).toBe(2)
  })

  it('returns null for a platform spec', async () => {
    const runner = makeCiRunner()
    expect(await runner.read({ kind: 'platform', timeoutMs: 1000 }, REF, { sha: 'x' })).toBeNull()
  })
})

describe('withCommandCi', () => {
  it('overrides the rollup with the command reading', async () => {
    const wrapped = withCommandCi(sourceOf(UPDATE), { 'acme/fmm': { kind: 'command', command: 'exit 0', timeoutMs: 5000 } }, makeCiRunner())
    const seen: WatchUpdate[] = []
    wrapped.subscribe(REF, (update) => seen.push(update))
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(seen).toHaveLength(1)
    expect(seen[0].snapshot?.checksRollup).toBe('success')
    expect(seen[0].snapshot?.headSha).toBe('abc123')
  })

  it('passes a platform repo through untouched', async () => {
    const wrapped = withCommandCi(sourceOf(UPDATE), undefined, makeCiRunner())
    const seen: WatchUpdate[] = []
    wrapped.subscribe(GITHUB, (update) => seen.push(update))
    expect(seen).toHaveLength(1)
    expect(seen[0].snapshot?.checksRollup).toBe('none')
  })
})
