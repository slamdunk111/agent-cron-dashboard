import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Format 1 of the plugin market index, checked structurally from in-repo
 * fixtures only. The canonical validator lives in the dsh global tree and is
 * exercised by `scripts/p8-market-index-check.mjs` (G2) — never here, so the
 * suite stays green on machines without that tree.
 */
const root = resolve(import.meta.dirname, '..')
const readJson = (relative: string) => JSON.parse(readFileSync(resolve(root, relative), 'utf8')) as Record<string, any>

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/
const COMMIT = /^[0-9a-f]{40}$/
const SEGMENT = /^[A-Za-z0-9._@+-]+$/
const isPath = (value: string) => value.split('/').every((segment) => segment !== '.' && segment !== '..' && SEGMENT.test(segment))
const MAX_TIMESTAMP = 1e11
const RAW_ICON = /^https:\/\/raw\.githubusercontent\.com\/slamdunk111\/agent-cron-dashboard\/([0-9a-f]{40})\/packages\/([A-Za-z0-9._@+-]+)\/icon\.svg$/

const manifests = new Map<string, Record<string, any>>([
  ['agent-cron-dashboard', readJson('packages/agent-cron-dashboard/package.json')],
  ['dsh-forge-gitcode', readJson('packages/dsh-forge-gitcode/package.json')],
])

const textOf = (value: unknown, path: string, problems: string[]): void => {
  if (typeof value === 'string') {
    if (value.trim() === '') problems.push(`${path} is empty`)
    return
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    problems.push(`${path} must be a string or a language object`)
    return
  }
  const entries = Object.entries(value as Record<string, unknown>)
  if (!('en' in (value as Record<string, unknown>))) problems.push(`${path} must contain en`)
  for (const [language, member] of entries) {
    if (!/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/.test(language)) problems.push(`${path}.${language} is not a lowercase language id`)
    if (typeof member !== 'string' || member.trim() === '') problems.push(`${path}.${language} is empty`)
  }
}

/** The format-1 rules this repository's generators must satisfy. */
function problems(index: Record<string, any>): string[] {
  const found: string[] = []
  if (index.format !== 1) found.push('$.format must be 1')
  textOf(index.title, '$.title', found)
  if (index.description !== undefined) textOf(index.description, '$.description', found)
  if (!Array.isArray(index.plugins) || index.plugins.length === 0) {
    found.push('$.plugins must be a non-empty array')
    return found
  }
  const names = new Set<string>()
  index.plugins.forEach((plugin: Record<string, any>, position: number) => {
    const at = `$.plugins[${position}]`
    if (typeof plugin.name !== 'string' || !PACKAGE_NAME.test(plugin.name)) found.push(`${at}.name is not an npm package name`)
    else if (names.has(plugin.name)) found.push(`${at}.name duplicates ${plugin.name}`)
    else names.add(plugin.name)
    textOf(plugin.title, `${at}.title`, found)
    if (typeof plugin.icon !== 'string' || !RAW_ICON.test(plugin.icon)) found.push(`${at}.icon is not the GitHub raw https single form`)
    const repository = plugin.repository
    if (typeof repository !== 'object' || repository === null || typeof repository.url !== 'string') found.push(`${at}.repository must be an object with a url`)
    else if (!String(repository.url).startsWith('https://')) found.push(`${at}.repository.url must be https`)
    if (repository?.directory !== undefined && !isPath(String(repository.directory))) found.push(`${at}.repository.directory is not a relative package path`)
    if (!Array.isArray(plugin.versions) || plugin.versions.length === 0) found.push(`${at}.versions must be a non-empty array`)
    const seen = new Set<string>()
    for (const [index2, version] of (plugin.versions ?? []).entries()) {
      const versionAt = `${at}.versions[${index2}]`
      if (typeof version.version !== 'string' || !SEMVER.test(version.version)) found.push(`${versionAt}.version is not an exact SemVer version`)
      else if (seen.has(version.version)) found.push(`${versionAt}.version duplicates ${version.version}`)
      else seen.add(version.version)
      const timestamp = version.publishTimestamp
      if (typeof timestamp !== 'number' || !Number.isInteger(timestamp) || timestamp < 0 || timestamp >= MAX_TIMESTAMP) {
        found.push(`${versionAt}.publishTimestamp must be an integer Unix second in [0, 10^11)`)
      }
      const source = version.source
      if (typeof source !== 'object' || source === null || source.type !== 'git') {
        found.push(`${versionAt}.source.type must be "git"`)
        continue
      }
      if (typeof source.url !== 'string' || !/^https:\/\/[^\s?#]+$/.test(source.url)) found.push(`${versionAt}.source.url must be an https URL without a query or fragment`)
      if (typeof source.url === 'string' && source.url.startsWith('git+')) found.push(`${versionAt}.source.url must drop the git+ prefix`)
      if (typeof source.commit !== 'string' || !COMMIT.test(source.commit)) found.push(`${versionAt}.source.commit must be a lowercase 40-hex commit`)
      if (source.path !== undefined && (typeof source.path !== 'string' || !isPath(source.path))) {
        found.push(`${versionAt}.source.path is not a relative package path`)
      }
      if (version.engines !== undefined) {
        const range = version.engines?.dsh
        if (typeof range !== 'string' || range.trim() === '' || range.startsWith('workspace:')) found.push(`${versionAt}.engines.dsh must be a SemVer range`)
      }
    }
  })
  return found
}

/** The index and the workspace manifests must describe the same packages. */
function manifestDrift(index: Record<string, any>): string[] {
  const drift: string[] = []
  if (manifests.get('agent-cron-dashboard')?.dsh?.client?.platform !== 'web') drift.push('main manifest dsh.client.platform is not "web"')
  const names = new Set(index.plugins.map((plugin: Record<string, any>) => plugin.name))
  for (const name of manifests.keys()) if (!names.has(name)) drift.push(`${name} is missing from the index`)
  for (const plugin of index.plugins) {
    const manifest = manifests.get(plugin.name)
    if (manifest === undefined) {
      drift.push(`${plugin.name} has no package manifest`)
      continue
    }
    const version = plugin.versions[0]
    if (version.version !== manifest.version) drift.push(`${plugin.name}: version ${version.version} != manifest ${manifest.version}`)
    if (version.engines.dsh !== manifest.engines.dsh) drift.push(`${plugin.name}: engines.dsh drift`)
    if (version.source.path !== manifest.repository.directory) drift.push(`${plugin.name}: source.path != repository.directory`)
    const repoUrl = String(manifest.repository.url).replace(/^git\+/, '')
    if (version.source.url !== repoUrl) drift.push(`${plugin.name}: source.url is not repository.url minus git+`)
    const icon = RAW_ICON.exec(plugin.icon)
    if (icon === null || icon[1] !== version.source.commit || icon[2] !== plugin.name) drift.push(`${plugin.name}: icon commit/name drift`)
  }
  return drift
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

describe('market index format 1', () => {
  it('accepts the in-repo fixture', () => {
    expect(problems(readJson('fixtures/market/index.json'))).toEqual([])
  })

  it('accepts market/index.json and matches the workspace manifests', () => {
    const index = readJson('market/index.json')
    expect(problems(index)).toEqual([])
    expect(manifestDrift(index)).toEqual([])
  })

  it('rejects a wrong format, a missing title and a git+ source url', () => {
    const base = readJson('market/index.json')
    const badFormat = clone(base)
    badFormat.format = 0
    expect(problems(badFormat)).toContain('$.format must be 1')
    const noTitle = clone(base)
    delete noTitle.title
    expect(problems(noTitle).some((problem) => problem.startsWith('$.title'))).toBe(true)
    const gitPlus = clone(base)
    for (const plugin of gitPlus.plugins) plugin.versions[0].source.url = `git+${plugin.versions[0].source.url}`
    expect(problems(gitPlus)).toContain('$.plugins[0].versions[0].source.url must drop the git+ prefix')
  })

  it('rejects non-integer timestamps, data/relative icons and unsafe paths', () => {
    const base = readJson('market/index.json')
    const floatTimestamp = clone(base)
    floatTimestamp.plugins[0].versions[0].publishTimestamp += 0.5
    expect(problems(floatTimestamp).some((problem) => problem.includes('publishTimestamp'))).toBe(true)
    const dataIcon = clone(base)
    dataIcon.plugins[0].icon = 'data:image/svg+xml;base64,AAAA'
    expect(problems(dataIcon).some((problem) => problem.includes('.icon'))).toBe(true)
    const relativeIcon = clone(base)
    relativeIcon.plugins[0].icon = 'icon.svg'
    expect(problems(relativeIcon).some((problem) => problem.includes('.icon'))).toBe(true)
    const escapePath = clone(base)
    escapePath.plugins[0].versions[0].source.path = '../outside'
    expect(problems(escapePath).some((problem) => problem.includes('source.path'))).toBe(true)
    const shortCommit = clone(base)
    shortCommit.plugins[0].versions[0].source.commit = 'abc'
    expect(problems(shortCommit).some((problem) => problem.includes('source.commit'))).toBe(true)
  })
})
