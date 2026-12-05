/**
 * P8 S3④ E2E-3 probe: runs inside a clean isolated dsh profile (web composition
 * with HMR) and performs the two profile operations the gate needs:
 *
 *   1. `plugin_manager` `install_bundle` of the rebuilt `build/packages/<name>`
 *      directories (agent-cron-dashboard + dsh-forge-gitcode), recording the
 *      service answer (`application` must be `applied`);
 *   2. `cordis_inspect_query` against the live Host `Config` provider
 *      (`listConfigs`, exact plugin `name`) to read the newly installed entries.
 *
 * It writes one JSON document to `P8_PROBE_OUT` so the outer driver can
 * transcribe machine values into `logs/p8-g3.log` without inventing any.
 *
 * The row exists only in the driver's `--patch` overlay; it is never part of
 * the shipped package.
 */
import { existsSync, writeFileSync } from 'node:fs'

/** Cordis plugin name (stable, used by the overlay row). */
export const name = 'p8-install-probe'

const OUT = process.env.P8_PROBE_OUT ?? ''
const BUILD_ROOT = process.env.P8_BUILD_ROOT ?? ''
const PACKAGES = ['agent-cron-dashboard', 'dsh-forge-gitcode']

/** Persist the accumulated probe state; later stages merge into it. */
function save(state) {
  writeFileSync(OUT, `${JSON.stringify(state, null, 2)}\n`)
}

/** Trim a thrown value to the message the log can carry. */
function reasonOf(error) {
  if (error instanceof Error) return error.message
  return String(error)
}

/** Plugin entry point: injection waits until the manager and inspect services exist. */
export function apply(ctx) {
  // A profile recomposition triggered by the installation reloads this row;
  // the second activation must not repeat the operation.
  if (existsSync(OUT)) return
  const state = { startedAt: new Date().toISOString(), packages: PACKAGES, stage: 'boot' }
  save(state)
  ctx.inject(['pluginManager', 'cordisInspect', 'loader'], async (scope) => {
    const signal = new AbortController().signal
    const dummyAgent = { id: 'p8-install-probe', session: undefined }
    try {
      const before = await scope.cordisInspect.query('host', 'Config', 'listConfigs', { offset: 0, limit: 100 }, dummyAgent, signal)
      state.stage = 'inspected-before'
      state.before = { total: before.total, names: before.entries.map((entry) => entry.name) }
      save(state)

      // HMR registers its profile watcher shortly after boot; install before
      // that answers `restart-required` (no-hmr) instead of applying live.
      await new Promise((resolve) => setTimeout(resolve, 6000))

      state.installs = []
      for (const pkg of PACKAGES) {
        const target = `${BUILD_ROOT}/${pkg}`
        const answer = await scope.pluginManager.installBundle(target, { enabled: true })
        state.installs.push({
          target,
          changed: answer.changed,
          application: answer.application,
          restartReason: answer.restartReason ?? null,
          stage: answer.stage,
          bundle: answer.bundle ?? null,
          version: answer.version ?? null,
          enabled: answer.enabled ?? null,
          errorCode: answer.error?.code ?? null,
          errorDiagnostic: answer.error?.diagnostic ?? null,
        })
        save(state)
      }

      // HMR applies the new bundle layers; give the Loader one recomposition
      // round before reading the live entries back.
      await new Promise((resolve) => setTimeout(resolve, 8000))

      state.stage = 'inspected-after'
      state.after = {}
      for (const pkg of PACKAGES) {
        const page = await scope.cordisInspect.query('host', 'Config', 'listConfigs', { name: pkg, offset: 0, limit: 100 }, dummyAgent, signal)
        state.after[pkg] = { total: page.total, entries: page.entries }
      }
      state.stage = 'done'
      state.ok = true
      save(state)
    } catch (error) {
      state.stage = 'failed'
      state.ok = false
      state.error = reasonOf(error)
      save(state)
    }
  })
}
