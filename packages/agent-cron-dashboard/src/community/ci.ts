/**
 * CI readings for the PR table (`CI 列可配置`, 2026-12-09).
 *
 * Two kinds, per repo, declared in `watch.ci`:
 *
 * - `platform`: the forge's own checks. GitHub fills `checksRollup` from
 *   `commits/{sha}/check-runs` inside `GithubProvider` already, so this kind is
 *   a pass-through. GitCode has **no** CI endpoint (measured 2026-12-08 against
 *   api/v5: `/commits/{sha}/check-runs`, `/pulls/{n}/check-runs`,
 *   `/commits/{sha}/status`, `/repos/.../pipelines` and
 *   `/projects/{id}/pipelines` all answer 404), so a GitCode repo that only
 *   declares `platform` gets the honest `no-endpoint` mode instead of a cell
 *   that quietly says "未配置".
 * - `command`: a private CI the owner wires in. The command runs with the PR in
 *   its environment — `WB_REPO`, `WB_PLATFORM`, `WB_PR`, `WB_SHA`, `WB_DIR` —
 *   in the repo's checkout (`cwd`, default `~/project/<repo>`), locally or over
 *   `ssh <host>`. Exit 0 is `success`, anything else (or a timeout) is
 *   `failure`; a missing binary is `none`.
 *
 * Readings are cached per `<repo>#<sha>` so a poll loop that re-reads the same
 * head commit does not re-run the command every cycle.
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { WatchRef, WatchSource, WatchUpdate } from './pr-watch.ts'

/** One repo's CI declaration (`watch.ci["owner/repo"]`). */
export interface CiSpec {
  readonly kind: 'platform' | 'command'
  readonly command?: string
  /** `ssh` destination; absent means "run on this machine". */
  readonly host?: string
  /** Where the command runs; default `~/project/<repo>`. */
  readonly cwd?: string
  readonly timeoutMs?: number
}

export type CiStatus = 'none' | 'pending' | 'success' | 'failure'

/**
 * What the cell can honestly say.
 * `no-endpoint` = the platform itself has no CI API (GitCode today).
 */
export type CiMode = 'platform' | 'command' | 'unconfigured' | 'no-endpoint'

/** Minimal `WatchRef` slice a plan lookup needs. */
type CiRef = { readonly platform: string; readonly owner: string; readonly repo: string }

/**
 * Look a repo up in the plan.
 *
 * Both `"platform/owner/repo"` and the shorter `"owner/repo"` are accepted, so
 * a profile can set one rule for a repository that lives on one forge only.
 * @param plan - decoded `watch.ci`.
 * @param ref - the change request's repository.
 * @returns the spec, or undefined when the repo is not in the plan.
 */
export function ciSpecOf(plan: Readonly<Record<string, CiSpec>> | undefined, ref: CiRef): CiSpec | undefined {
  if (plan === undefined) return undefined
  return plan[`${ref.platform}/${ref.owner}/${ref.repo}`] ?? plan[`${ref.owner}/${ref.repo}`]
}

/**
 * The mode the page labels a row with.
 * @param plan - decoded `watch.ci`.
 * @param ref - the change request's repository.
 * @returns platform | command | no-endpoint | unconfigured.
 */
export function ciModeOf(plan: Readonly<Record<string, CiSpec>> | undefined, ref: CiRef): CiMode {
  const spec = ciSpecOf(plan, ref)
  const gitcode = ref.platform === 'gitcode'
  if (spec === undefined) return gitcode ? 'no-endpoint' : 'platform'
  if (spec.kind === 'platform') return gitcode ? 'no-endpoint' : 'platform'
  return 'command'
}

/** One reading. */
export interface CiRun {
  readonly status: CiStatus
  readonly detail: string
}

/** The reader the PR watch talks to. */
export interface CiRunner {
  /**
   * Run (or reuse) the reading for one head commit.
   * @param spec - the repo's command spec.
   * @param ref - which change request.
   * @param head - its head sha (empty falls back to the branch).
   * @returns the reading, or null when the spec has no command.
   */
  read(spec: CiSpec, ref: WatchRef, head: { readonly sha: string; readonly branch?: string }): Promise<CiRun | null>
  /** Drop the cache (tests, or after a config reload). */
  forget(): void
}

/** Escapes one token for a POSIX shell. */
function shellQuote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`
}

/**
 * Run one command and map it onto a CI status.
 * @param spec - the command spec.
 * @param ref - which change request.
 * @param sha - head sha or branch.
 * @returns the reading.
 */
async function runOne(spec: CiSpec, ref: WatchRef, sha: string): Promise<CiRun> {
  // A repo that is not checked out at the default place would make `execFile`
  // fail with a bare ENOENT on the cwd; fall back to the home directory instead
  // and let the command itself decide what to do there.
  const wanted = spec.cwd ?? join(homedir(), 'project', ref.repo)
  const cwd = spec.host === undefined && !existsSync(wanted) ? homedir() : wanted
  const script = spec.command ?? ''
  if (script.trim() === '') return { status: 'none', detail: 'no command' }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    WB_REPO: `${ref.owner}/${ref.repo}`,
    WB_PLATFORM: ref.platform,
    WB_PR: String(ref.number),
    WB_SHA: sha,
    WB_DIR: cwd,
  }
  const local = spec.host === undefined
  const file = local ? 'bash' : 'ssh'
  const args = local
    ? ['-lc', script]
    : ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', spec.host ?? '', `cd ${shellQuote(cwd)} && bash -lc ${shellQuote(script)}`]
  const timeout = spec.timeoutMs ?? 120000
  return await new Promise<CiRun>((resolve) => {
    execFile(file, args, { cwd: local ? cwd : undefined, env, timeout, maxBuffer: 1 << 20 }, (error, stdout, stderr) => {
      const tail = `${String(stdout ?? '')}\n${String(stderr ?? '')}`
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '')
        .slice(-3)
        .join(' / ')
        .slice(0, 240)
      if (error === null) {
        resolve({ status: 'success', detail: `rc=0${tail === '' ? '' : ` ${tail}`}` })
        return
      }
      const code = (error as { code?: number | string }).code
      if (code === 'ENOENT') {
        resolve({ status: 'none', detail: local ? 'bash 不可用' : `ssh ${spec.host ?? ''} 不可用` })
        return
      }
      if ((error as { killed?: boolean }).killed === true) {
        resolve({ status: 'failure', detail: `超时 ${String(timeout)}ms${tail === '' ? '' : ` ${tail}`}` })
        return
      }
      resolve({ status: 'failure', detail: `rc=${String(code)}${tail === '' ? '' : ` ${tail}`}` })
    })
  })
}

/**
 * Build the CI reader.
 * @param options - `log` receives one line per executed command; `cacheMs`
 * bounds how long one head sha's reading is reused (default 5 minutes).
 * @returns the runner.
 */
export function makeCiRunner(options: { log?: (line: string) => void; cacheMs?: number } = {}): CiRunner {
  const cache = new Map<string, { readonly at: number; readonly run: CiRun }>()
  const cacheMs = options.cacheMs ?? 300000
  return {
    async read(spec, ref, head) {
      if (spec.kind !== 'command') return null
      const sha = head.sha === '' ? head.branch ?? 'head' : head.sha
      const key = `${ref.platform}/${ref.owner}/${ref.repo}#${sha}`
      const seen = cache.get(key)
      const now = Date.now()
      if (seen !== undefined && now - seen.at < cacheMs) return seen.run
      const run = await runOne(spec, ref, sha)
      cache.set(key, { at: now, run })
      options.log?.(`ci ${key}: ${run.status} (${run.detail})`)
      return run
    },
    forget() {
      cache.clear()
    },
  }
}

/**
 * Wrap a watch source so a `command` CI overrides the snapshot's rollup.
 *
 * `platform` repos pass through untouched: GitHub's own checks already carried
 * the reading this far.
 * @param source - the forge source.
 * @param plan - decoded `watch.ci`.
 * @param runner - the CI reader.
 * @returns the wrapped source.
 */
export function withCommandCi(source: WatchSource, plan: Readonly<Record<string, CiSpec>> | undefined, runner: CiRunner): WatchSource {
  return {
    subscribe(ref, listener) {
      return source.subscribe(ref, (update: WatchUpdate) => {
        const snapshot = update.snapshot
        const spec = ciSpecOf(plan, ref)
        if (snapshot === undefined || spec?.kind !== 'command') {
          listener(update)
          return
        }
        void runner.read(spec, ref, { sha: snapshot.headSha, branch: snapshot.headBranch }).then(
          (run) => {
            listener(run === null ? update : { ...update, snapshot: { ...snapshot, checksRollup: run.status, checksDetail: run.detail } })
          },
          () => listener(update),
        )
      })
    },
  }
}
