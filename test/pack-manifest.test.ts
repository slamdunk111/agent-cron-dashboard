import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { publishManifest } from '../scripts/pack-npm.mjs'

const root = resolve(import.meta.dirname, '..')
const source = JSON.parse(readFileSync(resolve(root, 'packages/agent-cron-dashboard/package.json'), 'utf8'))
const bundle = JSON.parse(readFileSync(resolve(root, 'packages/agent-cron-dashboard/package.json'), 'utf8'))

const FILES = [
  'index.js', 'index-impl.js', 'client/', 'locale/', 'skills/', 'assets/',
  'cordis.patch.yml', 'icon.svg', 'config.schema.json', 'README.md', 'LICENSE',
]

/**
 * What npm publishes has to be the built form. Publishing the TypeScript entry
 * means `dsh plugin add` dies inside `node_modules` on Node 22, which is exactly
 * how 0.2.0 shipped unusable.
 */
describe('npm publish manifest', () => {
  const manifest = publishManifest(source, { ...bundle, private: true, main: './index.js' }, FILES) as Record<string, any>

  it('points main and exports at the built JavaScript', () => {
    expect(manifest.main).toBe('./index.js')
    expect(manifest.exports['.']).toBe('./index.js')
    expect(manifest.exports['./client']).toBe('./client/index.js')
    expect(JSON.stringify(manifest.exports)).not.toMatch(/\.ts"/)
  })

  it('drops the private flag the bundle directory carries', () => {
    expect(manifest.private).toBeUndefined()
    expect(bundle.private).toBeUndefined()
  })

  it('keeps the probe asset and the config sample in the tarball', () => {
    expect(manifest.files).toContain('assets/')
    expect(manifest.files).toContain('config.schema.json')
    expect(manifest.files).toContain('skills/')
  })

  it('keeps the metadata a consumer needs', () => {
    expect(manifest.version).toBe(source.version)
    expect(manifest.repository.url).toBe('git+https://github.com/slamdunk111/agent-cron-dashboard.git')
    expect(manifest.repository.url).not.toContain('github.com/nawenyu/')
    expect(manifest.engines.dsh).toBe(source.engines.dsh)
    expect(manifest.peerDependencies['@deepseek-ai/dsh-storage-domain']).toBeDefined()
    expect(manifest.dsh.bundle.patch).toBe('./cordis.patch.yml')
  })

  it('does not invent an export for a package without a client half', () => {
    const forge = JSON.parse(readFileSync(resolve(root, 'packages/dsh-forge-gitcode/package.json'), 'utf8'))
    const published = publishManifest(forge, { ...forge }, ['index.js']) as Record<string, any>
    expect(published.exports['./client']).toBeUndefined()
  })
})
