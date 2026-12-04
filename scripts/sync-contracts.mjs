#!/usr/bin/env node
/**
 * Copies the frozen contracts into the packages that need them at runtime.
 *
 * dsh copies a linked package directory into the profile's node_modules, so a
 * relative import above the package (`../../../contracts/...`) cannot resolve
 * after installation. The main bundle therefore carries a generated copy of
 * `contracts/config-validate.ts`; this script is the single way it is updated.
 *
 * Usage: node scripts/sync-contracts.mjs [--check]
 *   --check  exits 1 when a generated copy is stale (used by the smoke gate)
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const COPIES = [
  {
    from: 'contracts/config-validate.ts',
    to: 'packages/agent-cron-dashboard/src/config-validate.ts',
    banner: `/**
 * Runtime validation of the frozen workbench config schema.
 *
 * GENERATED COPY: the source of truth is \`contracts/config-validate.ts\` in the
 * release repository; \`pnpm sync:contracts\` copies it into the package so the
 * published bundle is self-contained (dsh copies the linked package into the
 * profile node_modules, so relative hops above the package cannot resolve).
 */
`,
  },
  {
    from: 'contracts/forge-provider.ts',
    to: 'packages/dsh-forge-gitcode/src/contracts.ts',
    banner: `/**
 * Frozen forge provider contract (projection of
 * \`@deepseek-ai/dsh-experimental-forge\` types).
 *
 * GENERATED COPY: the source of truth is \`contracts/forge-provider.ts\` in the
 * release repository; \`pnpm sync:contracts\` copies it into the package so the
 * published bundle is self-contained (ADR P0-4).
 */
`,
  },
]

COPIES.push({
  from: 'contracts/config.schema.json',
  to: 'packages/agent-cron-dashboard/src/config.schema.json',
  banner: '',
  raw: true,
})

// P7b (D7): two generated copies the client half needs. Both carry zero
// imports, so the browser bundle never reaches above the package.
COPIES.push(
  {
    from: 'contracts/events.ts',
    to: 'packages/agent-cron-dashboard/src/generated/change-levels.ts',
    banner: `/**
 * Generated copy of the \`CHANGE_LEVELS\` literal table (P7b D7).
 *
 * GENERATED COPY: the source of truth is \`contracts/events.ts\` in the release
 * repository; \`pnpm sync:contracts\` extracts the table so the page half needs
 * no import. Do not edit.
 */
`,
    transform(source) {
      const start = source.indexOf('export const CHANGE_LEVELS')
      const end = source.indexOf('})\n', start)
      if (start < 0 || end < 0) throw new Error('contracts/events.ts: CHANGE_LEVELS block not found')
      const block = source.slice(start, end + 2).replace(/: Readonly<Record<ChangeKind, ChangeLevel>>/, '')
      return `${block.slice(0, -1)} as const)\n`
    },
  },
  {
    from: 'contracts/records.ts',
    to: 'packages/agent-cron-dashboard/src/generated/records-types.ts',
    banner: `/**
 * Generated copy of the record contracts (P7b D7).
 *
 * GENERATED COPY: the source of truth is \`contracts/records.ts\` in the release
 * repository. \`pnpm sync:contracts\` strips the two imports and inlines the
 * referenced types, so this copy has zero imports. Do not edit.
 */
`,
    transform(source) {
      const inlined = `/** Inlined stand-in of \`contracts/events.ts\` \`ChangeEvent\` (D7: no imports). */
export type ChangeEvent = {
  readonly at: string
  readonly kind: string
  readonly level: 'high' | 'medium'
  readonly summary: string
  readonly subject: {
    readonly scope: 'community' | 'fleet'
    readonly key: string
    readonly label: string
    readonly sourceId?: string
  }
  readonly evidence: readonly { readonly field: string; readonly before: unknown; readonly after: unknown }[]
}

/** Inlined stand-in of \`contracts/fleet-source.ts\` \`FleetRunStatus\` (D7: no imports). */
export type FleetRunStatus = 'ok' | 'failed' | 'timeout' | 'running'

`
      return inlined + source.split('\n').filter((line) => !line.startsWith('import ')).join('\n')
    },
  },
)

let stale = 0
for (const copy of COPIES) {
  const source = readFileSync(resolve(root, copy.from), 'utf8')
  // JSON copies are byte-identical (no header to strip); generated copies run
  // their own transform; the rest drop the source header.
  const body =
    copy.transform !== undefined
      ? copy.transform(source)
      : copy.raw === true
        ? source
        : source.replace(/^\/\*\*[\s\S]*?\*\/\s*/, '')
  const expected = copy.raw === true ? body : `${copy.banner}${body}`
  const target = resolve(root, copy.to)
  const current = existsSync(target) ? readFileSync(target, 'utf8') : ''
  if (current === expected) {
    console.log(`ok   ${copy.to}`)
    continue
  }
  stale += 1
  if (process.argv.includes('--check')) {
    console.log(`STALE ${copy.to} (run: pnpm sync:contracts)`)
  } else {
    writeFileSync(target, expected)
    console.log(`wrote ${copy.to}`)
  }
}
process.exit(stale === 0 ? 0 : 1)
