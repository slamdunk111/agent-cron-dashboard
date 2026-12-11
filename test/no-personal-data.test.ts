import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The repository is public. This test is the guard rail: whatever else lands,
 * no real credential and no author-specific host may come back.
 *
 * The patterns are built from pieces so that this file does not match itself,
 * and the allowlist is deliberately tiny: the two tests that feed fake secrets
 * into the redactor, and the probe's own self-test string.
 */
const root = resolve(import.meta.dirname, '..')

const ALLOW = new Set([
  'test/fleet-secret-mask.test.ts',
  'test/config-schema.test.ts',
  'test/no-personal-data.test.ts',
  'packages/agent-cron-dashboard/assets/agent_status_probe.py',
])

const BANNED = [
  { name: 'github token', pattern: new RegExp(`gh${'[opsu]'}_[A-Za-z0-9]{30,}`) },
  { name: 'gitlab token', pattern: new RegExp(`gl${'pat'}-[A-Za-z0-9]{18,}`) },
  { name: 'openai-style key', pattern: new RegExp(`sk${'-'}[A-Za-z0-9]{24,}`) },
  { name: 'private key block', pattern: new RegExp(`BEGIN [A-Z ]{0,20}PRIVATE ${'KEY'}`) },
  { name: 'author home directory', pattern: new RegExp(`/home/naw${'enyu'}\\b`) },
  { name: 'author login', pattern: new RegExp(`naw${'enyu139'}`) },
  { name: 'author machine a', pattern: new RegExp(`\\bg${'mk'}\\b`) },
  { name: 'author machine b', pattern: new RegExp(`\\bthun${'der'}\\b`, 'i') },
  { name: 'author machine c', pattern: new RegExp(`\\bmac${'mini'}\\b`, 'i') },
]

const SKIP_DIRS = new Set(['.git', 'node_modules', 'build', 'dist', 'coverage'])
const TEXT = /\.(ts|mjs|js|json|md|yml|yaml|py|sh|svg|txt)$/

function walk(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) walk(path, found)
    else if (TEXT.test(entry)) found.push(path)
  }
  return found
}

describe('no personal data in the public tree', () => {
  const files = walk(root).filter((path) => !ALLOW.has(relative(root, path)))

  it('scans a non-trivial number of files (the walker is not silently empty)', () => {
    expect(files.length).toBeGreaterThan(100)
  })

  it('finds no credential material', () => {
    const hits: string[] = []
    for (const path of files) {
      const text = readFileSync(path, 'utf8')
      for (const rule of BANNED.slice(0, 4)) {
        if (rule.pattern.test(text)) hits.push(`${relative(root, path)}: ${rule.name}`)
      }
    }
    expect(hits).toEqual([])
  })

  it('finds no author host names, home directories or logins', () => {
    const hits: string[] = []
    for (const path of files) {
      const text = readFileSync(path, 'utf8')
      for (const rule of BANNED.slice(4)) {
        if (rule.pattern.test(text)) hits.push(`${relative(root, path)}: ${rule.name}`)
      }
    }
    expect(hits).toEqual([])
  })

  it('keeps the shipped config template empty of identities and repos', () => {
    const patch = readFileSync(resolve(root, 'packages/agent-cron-dashboard/cordis.patch.yml'), 'utf8')
    expect(patch).not.toMatch(/token/i)
    expect(patch).not.toMatch(/github\.com\//)
  })
})
