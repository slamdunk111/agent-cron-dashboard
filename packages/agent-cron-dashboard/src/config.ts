/**
 * Frozen config module: `Config` (schemastery, validated by dsh at
 * activation) plus the typed layer (`validateWorkbenchConfig`) that mirrors
 * `../../contracts/config.schema.json`.
 *
 * Kept byte-for-byte transportable: it holds NO cross-package import
 * (`../../../contracts`) because dsh copies the linked package directory into
 * the profile's node_modules, which would break every `../` hop above it.
 */
import z from '@deepseek-ai/schemastery'
import {
  validateWorkbenchConfig,
  type WorkbenchConfig,
} from './config-validate.ts'

export type { WorkbenchConfig } from './config-validate.ts'
export { validateWorkbenchConfig, ConfigValidationError, validateTokenEnv } from './config-validate.ts'

const identity = z.object({
  platform: z.union(['github', 'gitcode'] as const).required(),
  username: z.string(),
  tokenEnv: z.string(),
})

const fleetSsh = z.object({
  host: z.string().required(),
  dbPath: z.string(),
  errorsLog: z.string(),
  jobsJson: z.string(),
  layout: z.union(['nas', 'executions'] as const),
  runsQuery: z.string(),
  sshOptions: z.array(z.string()),
})

/**
 * Decode an optional inner object WITHOUT materialising a default.
 *
 * schemastery decodes an absent object field to `{}` unless a default is
 * declared; `default(undefined)` then leaves the key out of the decoded config
 * (measured: absent input → key omitted, provided input → object kept, `null`
 * input → rejected). The cast only satisfies the `default()` typing, whose
 * parameter cannot spell `undefined` even though the runtime accepts it.
 */
function optionalObject<T>(schema: T): T {
  return (schema as unknown as { default(value: undefined): T }).default(undefined)
}

const fleetSource = z.object({
  id: z.string().required(),
  kind: z.union(['hermes-ssh', 'jiuwenswarm-local', 'ssh-sqlite', 'agent-status-ssh'] as const).required(),
  label: z.string(),
  enabled: z.boolean().default(true),
  // Same rule as `paths` below: `ssh` is only required by the kinds that read
  // a remote host (the typed layer names them), so an absent block must not be
  // materialised — a `jiuwenswarm-local` source has `paths` and no `ssh`.
  ssh: optionalObject(fleetSsh),
  // P9 addendum 0 (P0-3): an unset inner object must stay UNSET. Without the
  // explicit `undefined` default schemastery materialises `paths: {}` on every
  // source, and the typed validator then rejects `agent-status-ssh` (whose
  // contract has no `paths` key at all). A provided `paths` object is still
  // decoded and validated; an absent one is omitted from the decoded config.
  paths: optionalObject(z.object({ state: z.string() })),
  query: z.string(),
})

/**
 * Row config schema of the `workbench` plugin.
 *
 * Schemastery yields the fast runtime gate dsh applies to the YAML row; the
 * finer rules (credential literals, read-only queries, cross-field
 * requirements) run in the typed layer on every `apply`.
 */
export const Config = z.object({
  withFleet: z.boolean().default(false),
  identities: z.array(identity).default([]),
  watch: z
    .object({
      repos: z.array(z.string()).default([]),
      // Per-repo CI declaration, keyed `owner/repo` or `platform/owner/repo`:
      // `kind: platform` reads the forge's own checks, `kind: command` runs the
      // owner's private CI and maps its exit code onto the reading.
      ci: z
        .dict(
          z.object({
            kind: z.union(['platform', 'command'] as const).default('platform'),
            command: z.string(),
            host: z.string(),
            cwd: z.string(),
            timeoutMs: z.natural().min(1000).default(120000),
          }),
        )
        .default({}),
      issuePollIntervalMs: z.natural().min(60000).default(300000),
      prPollIntervalMs: z.natural().min(60000).default(300000),
      seedIntervalMs: z.natural().min(60000).default(900000),
    })
    .default({}),
  fleet: z.array(fleetSource).default([]),
  poll: z
    .object({
      fleetIntervalMs: z.natural().min(60000).default(300000),
      backoffMaxMs: z.natural().min(600000).default(3600000),
    })
    .default({}),
  analysis: z
    .object({
      llm: z.object({ enabled: z.boolean().default(true) }).default({}),
      greenRunsToVerify: z.natural().min(1).max(20).default(3),
      retentionDays: z.natural().min(7).max(3650).default(90),
    })
    .default({}),
  notify: z
    .object({
      actionCards: z.boolean().default(true),
      digest: z
        .object({
          enabled: z.boolean().default(true),
          cron: z.string().default('0 9 * * *'),
        })
        .default({}),
    })
    .default({}),
})

/** Normalize a schemastery-decoded row: the typed validator applies the defaults and the rules. */
export function resolveConfig(raw: unknown): WorkbenchConfig {
  return validateWorkbenchConfig(raw ?? {})
}
