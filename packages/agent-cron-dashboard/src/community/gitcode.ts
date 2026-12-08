/**
 * GitCode side of the PR watch.
 *
 * The forge adapter (`dsh-forge-gitcode`) is not part of this row's context, so
 * this module talks to the GitCode v5 REST API directly — the same shape the
 * GitHub adapter uses (`GithubProvider`), one poll loop per change request.
 *
 * What the API does and does not expose (measured against gitcode.com/api/v5):
 * - `GET /repos/{o}/{r}/pulls/{n}` → state, draft, mergeable, mergeable_state,
 *   head/base, user, updated_at.
 * - no `/pulls/{n}/reviews`, no `/pulls/{n}/check-runs`, no commit status:
 *   `checksRollup` stays `none` and the CI cell reads "未配置" until a private
 *   CI command is configured for that repo.
 * - `/pulls/{n}/comments` answers 200 (a plain list), and the detail payload
 *   carries `approval_reviewers`, so the review cell has real numbers: how many
 *   reviewers the merge gate still waits on, and how many comments the PR got.
 *   `reviewDecision` is `review-required` while a reviewer is still pending;
 *   with an empty list it stays `none` (nothing pending is not "approved").
 * - the token goes in a `private-token` header; `Authorization: Bearer` is
 *   rejected with 401 `token not found`.
 */
import { redact } from './identity.ts'
import type { ForgeSnapshot, WatchRef, WatchSource, WatchUpdate } from './pr-watch.ts'

const GITCODE_API = 'https://gitcode.com/api/v5'

/** One row of `GET /pulls` / `GET /pulls/{n}`. */
interface GitcodePullJson {
  readonly number?: number
  readonly state?: string
  readonly draft?: boolean
  readonly title?: string
  readonly html_url?: string
  readonly merged_at?: string | null
  readonly updated_at?: string
  readonly closed_at?: string | null
  readonly user?: { readonly login?: string }
  readonly head?: { readonly ref?: string; readonly sha?: string }
  readonly base?: { readonly ref?: string }
  readonly mergeable?: boolean
  readonly mergeable_state?: { readonly state?: boolean; readonly conflict_passed?: boolean } | null
  /** Reviewers the merge gate waits on (GitCode has no `reviews` endpoint). */
  readonly approval_reviewers?: readonly { readonly login?: string; readonly name?: string }[]
  readonly assignees?: readonly { readonly login?: string; readonly name?: string }[]
}

/** One read of the API: a path under `/api/v5`, the raw JSON text back. */
export interface GitcodeRunner {
  (path: string): Promise<string>
}

/** A runner backed by the GitCode REST API with a personal access token. */
export function fetchGitcodeRunner(token: string): GitcodeRunner {
  return async (path: string): Promise<string> => {
    const response = await globalThis.fetch(`${GITCODE_API}/${path.replace(/^\//, '')}`, {
      headers: {
        // GitCode rejects `Authorization: Bearer`; the header below is its own.
        'private-token': token,
        Accept: 'application/json',
        'User-Agent': 'agent-cron-dashboard',
      },
    })
    const text = await response.text()
    if (!response.ok) throw new Error(`HTTP ${String(response.status)}: ${text.slice(0, 200)}`)
    return text.trim()
  }
}

/** Map one thrown runner error (message starts with `HTTP <status>`) to a forge failure. */
function failureOf(error: unknown): { code: string; message: string } {
  const message = error instanceof Error ? error.message : String(error)
  const status = Number((/HTTP (\d{3})/.exec(message) ?? [])[1] ?? 0)
  if (status === 401 || status === 403) return { code: 'unauthenticated', message }
  if (status === 404) return { code: 'not-found', message }
  if (/timed out|ETIMEDOUT|timeout/i.test(message)) return { code: 'unavailable', message: `timeout: ${message}` }
  return { code: 'unavailable', message }
}

/**
 * Project one GitCode pull payload into the snapshot the watch stores.
 * @param ref - the watched change request.
 * @param pull - the `GET /pulls/{n}` payload.
 * @returns the snapshot (no failure path: the caller only calls this on 200).
 */
export function snapshotOfGitcode(
  ref: WatchRef,
  pull: GitcodePullJson,
  comments: readonly { readonly body?: string }[] = [],
): { snapshot: ForgeSnapshot } {
  const merged = typeof pull.merged_at === 'string' && pull.merged_at.length > 0
  const state: ForgeSnapshot['state'] = merged ? 'merged' : pull.state === 'open' ? 'open' : 'closed'
  const mergeableState = pull.mergeable_state ?? null
  const conflicting = mergeableState?.conflict_passed === false
  const reviewers = (pull.approval_reviewers ?? [])
    .map((entry) => entry.login ?? entry.name ?? '')
    .filter((name) => name !== '')
  // GitCode answers the merge gate with `can_merge_check`/`mergeable_state` and
  // the approver list; an empty list means no reviewer is pending (which is not
  // the same as "approved", so the cell shows the list itself, not a verdict).
  const reviewDecision: ForgeSnapshot['reviewDecision'] =
    state === 'open' && reviewers.length > 0 ? 'review-required' : 'none'
  const mergeability: ForgeSnapshot['mergeability'] =
    conflicting ? 'conflicting' : pull.mergeable === true ? 'mergeable' : pull.mergeable === false ? 'conflicting' : 'unknown'
  return {
    snapshot: {
      title: pull.title ?? '',
      state,
      draft: pull.draft === true,
      author: pull.user?.login ?? null,
      headBranch: pull.head?.ref ?? '',
      headSha: pull.head?.sha ?? '',
      baseBranch: pull.base?.ref ?? '',
      additions: 0,
      deletions: 0,
      mergeability,
      // GitCode already answers the whole gate in `mergeable_state.state`.
      mergeReady: state === 'open' && pull.draft !== true && mergeableState?.state === true,
      reviewDecision,
      reviewers,
      commentCount: comments.length,
      checks: [],
      checksRollup: 'none',
      updatedAt: pull.updated_at ?? new Date(0).toISOString(),
      closedAt: pull.closed_at ?? null,
    },
  }
}

/** One read of a change request, exposed for tests and for the smoke script. */
export async function fetchGitcode(
  ref: WatchRef,
  runner: GitcodeRunner,
): Promise<{ snapshot: ForgeSnapshot } | { code: string; message: string }> {
  let text: string
  try {
    text = await runner(`repos/${ref.owner}/${ref.repo}/pulls/${String(ref.number)}`)
  } catch (error) {
    return failureOf(error)
  }
  let pull: GitcodePullJson
  try {
    pull = JSON.parse(text) as GitcodePullJson
  } catch {
    return { code: 'unavailable', message: 'pull payload is not JSON' }
  }
  let comments: readonly { readonly body?: string }[] = []
  try {
    const raw = await runner(`repos/${ref.owner}/${ref.repo}/pulls/${String(ref.number)}/comments`)
    const parsed = JSON.parse(raw) as unknown
    if (Array.isArray(parsed)) comments = parsed as readonly { readonly body?: string }[]
  } catch {
    // The comment list is a nicety: a PR without it still has a valid snapshot.
    comments = []
  }
  return snapshotOfGitcode(ref, pull, comments)
}

/** Options for `GitcodeProvider`. */
export interface GitcodeProviderOptions {
  readonly runner?: GitcodeRunner
  readonly intervalMs?: number
  readonly now?: () => Date
  readonly log?: (line: string) => void
}

/** The watch key of one GitCode change request. */
export function gitcodeKey(ref: WatchRef): string {
  return `gitcode/${ref.owner}/${ref.repo}/${String(ref.number)}`
}

/** GitCode side of the watch: one poll loop per change request, backed off on failure. */
export class GitcodeProvider implements WatchSource {
  /** Concurrency ceiling: the GitCode API is stricter than GitHub's. */
  static readonly CONCURRENCY = 2
  /** Quota ceiling: at most this many change requests watched at once. */
  static readonly MAX_WATCHED = 40
  private readonly runner: GitcodeRunner
  private readonly intervalMs: number
  private readonly now: () => Date
  private readonly log: (line: string) => void
  private readonly watches = new Map<string, { stopped: boolean }>()
  private readonly failures = new Map<string, number>()
  private active = 0
  private readonly slots: Array<() => void> = []

  constructor(options: GitcodeProviderOptions = {}) {
    this.runner = options.runner ?? fetchGitcodeRunner(process.env.GITCODE_TOKEN ?? '')
    this.intervalMs = options.intervalMs ?? 60_000
    this.now = options.now ?? (() => new Date())
    this.log = options.log ?? ((line: string) => console.log(redact(line, [])))
  }

  /** How many change requests have an active loop. */
  get watched(): number {
    return this.watches.size
  }

  /**
   * Start polling one change request.
   * @param ref - the change request to watch.
   * @param listener - receives every reading (or failure).
   * @returns disposer that stops the loop and clears its backoff state.
   */
  subscribe(ref: WatchRef, listener: (update: WatchUpdate) => void): () => void {
    const key = gitcodeKey(ref)
    if (this.watches.size >= GitcodeProvider.MAX_WATCHED && !this.watches.has(key)) {
      this.log(`health community:gitcode state=degraded message="GitCode quota limit, not watching ${ref.owner}/${ref.repo}#${String(ref.number)}"`)
      return () => {}
    }
    const handle = { stopped: false }
    this.watches.set(key, handle)
    const poll = async (): Promise<void> => {
      if (handle.stopped) return
      if (this.active >= GitcodeProvider.CONCURRENCY) await new Promise<void>((resolveSlot) => this.slots.push(resolveSlot))
      this.active += 1
      let result: Awaited<ReturnType<typeof fetchGitcode>>
      try {
        result = await fetchGitcode(ref, this.runner)
      } finally {
        this.active -= 1
        const next = this.slots.shift()
        if (next !== undefined) next()
      }
      if (handle.stopped) return
      const fetchedAt = this.now().getTime()
      if ('code' in result) {
        this.failures.set(key, (this.failures.get(key) ?? 0) + 1)
        if (result.code === 'unauthenticated') handle.stopped = true
        listener({ key, fetchedAt, failure: result })
      } else {
        this.failures.delete(key)
        listener({ key, fetchedAt, snapshot: result.snapshot })
        if (result.snapshot.state === 'merged') {
          handle.stopped = true
          this.watches.delete(key)
          return
        }
      }
      if (handle.stopped) return
      const backoff = Math.min(600_000, this.intervalMs * 2 ** Math.min(4, this.failures.get(key) ?? 0))
      const timer = setTimeout(() => void poll(), backoff)
      if (timer.unref !== undefined) timer.unref()
    }
    void poll()
    return () => {
      handle.stopped = true
      this.watches.delete(key)
      this.failures.delete(key)
    }
  }
}
