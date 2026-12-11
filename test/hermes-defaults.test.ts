import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { HERMES_DEFAULTS, HermesSshAdapter } from '../packages/agent-cron-dashboard/src/fleet/hermes-ssh.ts'
import type { FleetSourceConfig } from '../contracts/fleet-source.ts'

/**
 * The default hermes paths used to be `/root/.hermes/...`, i.e. a root-owned
 * install on one specific box. Everybody else's hermes lives under `$HOME`, so
 * the default has to follow the account that runs dsh.
 */
describe('hermes defaults follow the host home', () => {
  it('resolves under homedir, not /root', () => {
    expect(HERMES_DEFAULTS.dbPath).toBe(join(homedir(), '.hermes', 'state.db'))
    expect(HERMES_DEFAULTS.jobsJson).toBe(join(homedir(), '.hermes', 'cron', 'jobs.json'))
    expect(HERMES_DEFAULTS.errorsLog).toBe(join(homedir(), '.hermes', 'logs', 'errors.log'))
    expect(HERMES_DEFAULTS.dbPath.startsWith('/root/')).toBe(false)
  })

  it('lets an explicit config win, so a root-owned install still works', () => {
    const config: FleetSourceConfig = {
      id: 'nas-hermes',
      kind: 'hermes-ssh',
      ssh: { host: 'nas', dbPath: '/root/.hermes/state.db' },
    }
    const adapter = new HermesSshAdapter({ config, run: async () => ({ code: 0, stdout: '', stderr: '' }) }) as unknown as { dbPath: string; jobsJson: string }
    expect(adapter.dbPath).toBe('/root/.hermes/state.db')
    expect(adapter.jobsJson).toBe(HERMES_DEFAULTS.jobsJson)
  })
})
