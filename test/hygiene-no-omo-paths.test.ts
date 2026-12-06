import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

/**
 * Guard: `.omo/` is the untracked evidence/plan workspace (gitignored), so a
 * clean checkout does not have it. Test and source code must only read tracked
 * fixtures (`test/fixtures/`, `fixtures/`), never reach into `.omo/`.
 *
 * The marker is assembled at run time so this file's own source never matches
 * the scan below.
 */
const ROOT = resolve(import.meta.dirname, '..')
const OMO = ['.', 'omo'].join('')
const NEEDLES = [`${OMO}/evidence`, `${OMO}/plans`]
const SOURCE_RE = /\.(ts|tsx|mts|cts|js|mjs)$/

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...walk(path))
      continue
    }
    if (SOURCE_RE.test(entry.name)) out.push(path)
  }
  return out
}

function packageSources(): string[] {
  const packages = resolve(ROOT, 'packages')
  return readdirSync(packages, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => resolve(packages, entry.name, 'src'))
    .filter((dir) => {
      try {
        readdirSync(dir)
        return true
      } catch {
        return false
      }
    })
}

describe('repository hygiene: tracked sources never depend on the .omo workspace', () => {
  it('has no .omo evidence/plan path under test/ or packages/*/src', () => {
    const files = [...walk(resolve(ROOT, 'test')), ...packageSources().flatMap((dir) => walk(dir))]
    const offenders = files.flatMap((file) => {
      const body = readFileSync(file, 'utf8')
      return NEEDLES.filter((needle) => body.includes(needle)).map((needle) => `${relative(ROOT, file)} -> ${needle}`)
    })
    expect(offenders).toEqual([])
  })
})
