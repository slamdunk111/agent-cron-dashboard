/**
 * "Was this file the process entry point?" — asked with both sides resolved.
 *
 * The naive `resolve(process.argv[1]) === fileURLToPath(import.meta.url)` is
 * wrong on macOS: `/tmp` is a symlink to `/private/tmp`, so a script started as
 * `/tmp/x/bootstrap.mjs` compared `/tmp/x/...` against `/private/tmp/x/...`,
 * decided it was being imported, and exited 0 with no output at all. Silent
 * no-op is the worst failure mode a bootstrap can have.
 *
 * @param {string} metaUrl - pass `import.meta.url`
 * @returns {boolean}
 */
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export function isMain(metaUrl) {
  const entry = process.argv[1]
  if (entry === undefined) return false
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(metaUrl))
  } catch {
    return false
  }
}
