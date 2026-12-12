#!/usr/bin/env node
/**
 * Materialise the npm form of both packages.
 *
 * The npm form and the `install_bundle` form are not the same thing: dsh loads
 * a plugin entry with a dynamic `import()`, and Node 22 refuses to strip types
 * from a `.ts` entry inside `node_modules` (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`).
 * Publishing the TypeScript sources therefore produces a tarball nobody can
 * activate. This script takes the esbuild output of `build-bundles.mjs` — plain
 * ESM, `assets/` and the config sample included — and writes a publishable
 * directory per package under `build/npm/<name>/`.
 *
 * Differences from `build/packages/<name>` (which stays `private: true` so an
 * accidental `npm publish` from there cannot ship a half-manifest):
 *   - `private` removed, `repository` / `description` / `keywords` / `peerDependencies`
 *     / `engines` / `dsh` copied from the source package.json;
 *   - `files` written explicitly, so `npm pack` keeps `assets/` and `config.schema.json`.
 *
 * Usage:
 *   node scripts/pack-npm.mjs                 # build + materialise the dirs
 *   node scripts/pack-npm.mjs --pack          # ... and `npm pack` each one
 *   node scripts/pack-npm.mjs --publish       # ... gate on a clean container, then `npm publish`
 *
 * `--publish` refuses to publish until `scripts/release-gate.mjs` has installed
 * these same tarballs on a fresh container and seen the board boot. `--skip-gate`
 * exists for an emergency and prints what you just skipped.
 */
import { execFileSync } from 'node:child_process'
import { isMain } from './is-main.mjs'
import { runGate } from './release-gate.mjs'
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const npmRoot = resolve(root, 'build/npm')

const PACKAGES = [
  { dir: 'packages/agent-cron-dashboard', files: ['index.js', 'index-impl.js', 'client/', 'locale/', 'skills/', 'assets/', 'cordis.patch.yml', 'icon.svg', 'config.schema.json', 'README.md', 'LICENSE'] },
  { dir: 'packages/dsh-forge-gitcode', files: ['index.js', 'index-impl.js', 'locale/', 'cordis.patch.yml', 'icon.svg', 'README.md', 'LICENSE'] },
]

/**
 * The manifest that goes into the tarball. Pure so the test can assert the
 * publish shape without building: `main` must point at the built index, the
 * `private` flag must be gone, and `assets/` must survive `npm pack`.
 */
export function publishManifest(source, bundleManifest, files) {
  const manifest = { ...bundleManifest }
  delete manifest.private
  manifest.version = source.version
  manifest.description = source.description
  manifest.license = source.license
  manifest.keywords = source.keywords
  manifest.repository = source.repository
  manifest.peerDependencies = source.peerDependencies
  manifest.engines = source.engines
  manifest.dsh = source.dsh
  manifest.main = './index.js'
  manifest.exports = {
    '.': './index.js',
    ...(source.exports['./client'] !== undefined ? { './client': './client/index.js' } : {}),
    './locale/*.json': './locale/*.json',
    './icon': './icon.svg',
  }
  manifest.files = files
  return manifest
}

function main() {
  const mode = process.argv.includes('--publish') ? 'publish' : process.argv.includes('--pack') ? 'pack' : 'materialise'
  execFileSync(process.execPath, [resolve(here, 'build-bundles.mjs')], { stdio: 'inherit' })

  rmSync(npmRoot, { recursive: true, force: true })
  const built = []
  for (const pkg of PACKAGES) {
    const src = resolve(root, pkg.dir)
    const bundle = resolve(root, 'build', pkg.dir)
    if (!existsSync(resolve(bundle, 'index.js'))) throw new Error(`${pkg.dir}: build output missing (index.js)`)
    const source = JSON.parse(readFileSync(resolve(src, 'package.json'), 'utf8'))
    const out = resolve(npmRoot, source.name)
    cpSync(bundle, out, { recursive: true })

    const manifest = publishManifest(source, JSON.parse(readFileSync(resolve(out, 'package.json'), 'utf8')), pkg.files)
    writeFileSync(resolve(out, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    built.push(out)
    console.log(`materialised ${source.name}@${source.version} -> ${out.slice(root.length + 1)}`)
  }

  if (mode === 'publish') {
    const skip = process.argv.includes('--skip-gate')
    if (skip) {
      console.log('WARNING: --skip-gate — publishing without installing the tarballs on a clean machine')
    } else {
      console.log('release gate: installing these tarballs on a clean container first')
      // Both legs or nothing: the container covers Linux, the Mac covers the
      // pnpm/symlink class of bugs that only shows up on macOS.
      const verdict = runGate({ dirs: built, requireMac: true })
      if (!verdict.ok) {
        console.error('release gate failed; nothing was published')
        process.exit(1)
      }
    }
  }

  if (mode !== 'materialise') {
    for (const dir of built) {
      const args = mode === 'pack' ? ['pack', '--silent'] : ['publish', '--access', 'public']
      console.log(`npm ${args[0]} ${dir.slice(root.length + 1)}`)
      process.stdout.write(execFileSync('npm', args, { cwd: dir, encoding: 'utf8' }))
    }
  }

  if (mode === 'materialise') console.log('next: node scripts/pack-npm.mjs --pack  (or --publish)')
}

// Imported by test/pack-manifest.test.ts for the pure manifest; only the CLI
// invocation builds and copies.
if (isMain(import.meta.url)) main()
