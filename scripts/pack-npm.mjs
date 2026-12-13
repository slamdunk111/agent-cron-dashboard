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
import { createHash } from 'node:crypto'
import { isMain } from './is-main.mjs'
import { runGate } from './release-gate.mjs'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const npmRoot = resolve(root, 'build/npm')

const PACKAGES = [
  { dir: 'packages/agent-cron-dashboard', files: ['index.js', 'index-impl.js', 'client/', 'locale/', 'skills/', 'assets/', 'cordis.patch.yml', 'icon.svg', 'config.schema.json', 'README.md', 'LICENSE'] },
  { dir: 'packages/dsh-forge-gitcode', files: ['index.js', 'index-impl.js', 'locale/', 'cordis.patch.yml', 'icon.svg', 'README.md', 'LICENSE'] },
]

/**
 * npm on a build box is usually pointed at a mirror (`registry.npmmirror.com`)
 * while the token in `~/.npmrc` was issued by `registry.npmjs.org`. Publishing
 * without naming the registry half-fails: `npm whoami` answers ENEEDAUTH and the
 * mirror refuses the PUT. The tarball was verified against the real registry, so
 * that is where it has to land; `NPM_REGISTRY` is only for a private mirror run.
 */
export const REGISTRY = 'https://registry.npmjs.org/'

export function publishArgs(registry = REGISTRY) {
  return ['publish', '--access', 'public', `--registry=${registry}`]
}

/**
 * Why publishing now would be a mistake, or null when it is safe.
 *
 * Two ways to end up with one package out and the other not: no identity for
 * this registry (npm dies on the first publish) and a version that already
 * exists (409 on the first). Both are cheap to check before touching anything.
 */
export function publishBlocker({ whoami, alreadyPublished = [], registry = REGISTRY }) {
  const who = String(whoami ?? '').trim()
  if (who === '' || who.startsWith('npm error')) {
    return `no npm identity for ${registry} — 看 ~/.npmrc 里这个 registry 的 _authToken，别让默认镜像把认证吃掉`
  }
  if (alreadyPublished.length > 0) {
    return `${alreadyPublished.join(', ')} 已经挂在 ${registry} 上了，改版本号再发`
  }
  return null
}

/**
 * What the registry served back, not what we believe we uploaded.
 *
 * A publish can return 0 while the page keeps whatever the previous version
 * shipped — 0.2.2 went out exactly that way: new README in the repo, old
 * README inside the tarball, npm page unchanged, nobody noticed until a user
 * opened it. "Published" is not "in effect"; this compares the tarball the
 * registry hands back with the one just packed.
 */
export async function verifyPublished(dir, registry = REGISTRY, { attempts = 10, delayMs = 30000 } = {}) {
  const { name, version } = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8'))
  const base = registry.replace(/\/$/, '')
  // npm answers 404 for a few minutes after a successful publish ("being
  // processed"); a single immediate read reports a failure that did not happen.
  let document
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const doc = await fetch(`${base}/${name}/${version}`, { headers: { accept: 'application/json' } })
    if (doc.ok) {
      document = await doc.json()
      break
    }
    if (doc.status !== 404) throw new Error(`${name}@${version}: registry answered ${doc.status}`)
    if (attempt === attempts) {
      throw new Error(`${name}@${version}: still 404 after ${attempts} reads over ${Math.round((attempts * delayMs) / 1000)}s — 可能还在处理，去 registry 手动看一眼`)
    }
    console.log(`waiting for ${name}@${version} to show up on ${base} (${attempt}/${attempts})`)
    await new Promise((resolve_) => setTimeout(resolve_, delayMs))
  }
  const tarball = document?.dist?.tarball
  if (!tarball) throw new Error(`${name}@${version}: registry document has no dist.tarball`)
  const download = await fetch(tarball)
  if (!download.ok) throw new Error(`${name}@${version}: tarball download answered ${download.status}`)
  const scratch = mkdtempSync(join(tmpdir(), 'acd-verify-'))
  try {
    writeFileSync(join(scratch, 'p.tgz'), Buffer.from(await download.arrayBuffer()))
    const published = execFileSync('tar', ['xzOf', join(scratch, 'p.tgz'), 'package/README.md'], { encoding: 'utf8' })
    const digest = (text) => createHash('sha256').update(text).digest('hex')
    if (digest(published) !== digest(readFileSync(resolve(dir, 'README.md'), 'utf8'))) {
      throw new Error(`${name}@${version}: the registry README is not the one we packed — 发上去了，但页面上还是旧的`)
    }
    console.log(`verified ${name}@${version}: registry tarball README matches what we packed`)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

function probeWhoami(registry) {
  try {
    return execFileSync('npm', ['whoami', `--registry=${registry}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return ''
  }
}

function probePublished(dir, registry) {
  const { name, version } = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8'))
  try {
    execFileSync('npm', ['view', `${name}@${version}`, 'version', `--registry=${registry}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    return `${name}@${version}`
  } catch {
    return null
  }
}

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

async function main() {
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

  const registry = process.env.NPM_REGISTRY || REGISTRY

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

    const alreadyPublished = built.map((dir) => probePublished(dir, registry)).filter(Boolean)
    const blocker = publishBlocker({ whoami: probeWhoami(registry), alreadyPublished, registry })
    if (blocker) {
      console.error(`publish blocked: ${blocker}`)
      process.exit(1)
    }
  }

  if (mode !== 'materialise') {
    for (const dir of built) {
      const args = mode === 'pack' ? ['pack', '--silent'] : publishArgs(registry)
      console.log(`npm ${args[0]} ${dir.slice(root.length + 1)}`)
      process.stdout.write(execFileSync('npm', args, { cwd: dir, encoding: 'utf8' }))
    }
  }

  if (mode === 'publish') {
    for (const dir of built) await verifyPublished(dir, registry)
    console.log('publish verified: the registry is serving the tarballs we just packed')
  }

  if (mode === 'materialise') console.log('next: node scripts/pack-npm.mjs --pack  (or --publish)')
}

// Imported by test/pack-manifest.test.ts for the pure manifest; only the CLI
// invocation builds and copies.
if (isMain(import.meta.url)) await main()
