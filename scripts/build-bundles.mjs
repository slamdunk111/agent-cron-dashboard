#!/usr/bin/env node
/**
 * Build step of the skeleton: compiles the TypeScript sources of both
 * packages into plain ESM JavaScript for the dsh loader.
 *
 * The loader loads plugin entry `main`/`exports["."]` via a dynamic
 * `import()`, so a `.ts` entry cannot be activated by dsh (0.2.2-rc.1 has no
 * runtime TypeScript loader). This script therefore:
 *   1. copies `package.json`, `cordis.patch.yml`, `locale/`, `icon.svg` into
 *      `build/<package>/` (the directory handed to `plugin_manager
 *      install_bundle`), with `main`/`exports` rewritten to the built files;
 *   2. builds `src/index.ts` -> `index.js` (ESM, `cordis`/`zod` external, other
 *      relative imports inlined);
 *   3. builds the main package's `client/index.ts` -> `client/index.js` and
 *      leaves a marker comment so the JS is importable outside the browser
 *      `__ModuleLoader__` host.
 *
 * Usage: node scripts/build-bundles.mjs
 */
import { build } from 'esbuild'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const outRoot = resolve(root, 'build')

const PACKAGES = [
  {
    dir: 'packages/dsh-forge-gitcode',
    entry: 'src/index.ts',
    out: 'index.js',
    // The contract shapes are types only; the experimental-forge type module is
    // also type-only at runtime, so importing it is free of a real dependency.
    externals: ['cordis', '@deepseek-ai/cordis', '@deepseek-ai/dsh-experimental-forge'],
  },
  {
    dir: 'packages/agent-cron-dashboard',
    entry: 'src/index.ts',
    out: 'index.js',
    externals: ['cordis', '@deepseek-ai/cordis', '@deepseek-ai/schemastery', '@deepseek-ai/dsh-storage-domain', 'zod'],
    client: { entry: 'client/index.ts', out: 'client/index.js' },
  },
]

async function main() {
  rmSync(outRoot, { recursive: true, force: true })
  for (const pkg of PACKAGES) {
    const pkgDir = resolve(root, pkg.dir)
    const outDir = resolve(outRoot, pkg.dir)
    mkdirSync(outDir, { recursive: true })
    for (const asset of ['locale', 'icon.svg', 'cordis.patch.yml', 'README.md', 'skills']) {
      if (existsSync(resolve(pkgDir, asset))) cpSync(resolve(pkgDir, asset), resolve(outDir, asset), { recursive: true })
    }
    // The P9 probe ships inside the package (`assets/`); `dsh-forge-gitcode` has
    // no assets directory, so the copy is conditional (外审 P0-2: an unconditional
    // cpSync would ENOENT on that package).
    if (existsSync(resolve(pkgDir, 'assets'))) {
      cpSync(resolve(pkgDir, 'assets'), resolve(outDir, 'assets'), { recursive: true })
    }
    // The config sample has to travel with the package: an installer who only
    // has the tarball needs to know what `identities` / `watch` / `fleet` take.
    const schema = resolve(pkgDir, 'src/config.schema.json')
    if (existsSync(schema)) cpSync(schema, resolve(outDir, 'config.schema.json'))
    const licence = resolve(root, 'LICENSE')
    if (existsSync(licence)) cpSync(licence, resolve(outDir, 'LICENSE'))
    const manifest = JSON.parse(readFileSync(resolve(pkgDir, 'package.json'), 'utf8'))
    manifest.private = true
    manifest.main = './index.js'
    manifest.exports = {
      '.': './index.js',
      ...(pkg.client ? { './client': './client/index.js' } : {}),
      './locale/*.json': './locale/*.json',
      './icon': './icon.svg',
    }
    manifest.files = undefined
    writeFileSync(resolve(outDir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)

    // dsh's loader performs `import()` on the row's package and reads the
    // NAMED exports of the entry module (`apply`, `name`, `Config`, ...), not
    // esbuild's anonymous export wrapper. Bundle to `<entry>-impl.js` and have
    // `index.js` re-export that module scope under the same names.
    const entryPath = resolve(pkgDir, pkg.entry)
    const implName = `${basename(pkg.entry, '.ts')}-impl`
    await build({
      entryPoints: [entryPath],
      outfile: resolve(outDir, `${implName}.js`),
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node22',
      external: pkg.externals,
      logLevel: 'warning',
    })
    // The loader needs the entry's own bindings by name; a plain
    // `export * from "./<impl>.js"` line is exactly that when esbuild records
    // every binding as a named export (it does, for these entries).
    writeFileSync(resolve(outDir, pkg.out), `export * from "./${implName}.js"\n`)

    if (pkg.client) {
      await build({
        entryPoints: [resolve(pkgDir, pkg.client.entry)],
        outfile: resolve(outDir, pkg.client.out),
        bundle: true,
        // The Web loader takes this file as a classic script that registers
        // through `window.__ModuleLoader__`; an ESM build keeps the source's
        // top-level `export` block, which the browser rejects ("Unexpected
        // token 'export'", measured in the real host on 0.2.2-rc.1). IIFE
        // emits no top-level export and runs the registration immediately.
        format: 'iife',
        platform: 'browser',
        target: 'es2022',
        logLevel: 'warning',
      })
      // The browser module registers itself through `__ModuleLoader__`; the
      // leading marker keeps the built file importable outside the browser
      // loader (smoke checks import it only to prove it parses).
      const built = readFileSync(resolve(outDir, pkg.client.out), 'utf8')
      writeFileSync(resolve(outDir, pkg.client.out), `// built from client/index.ts; loaded by the web client loader\n${built}`)
    }
    console.log(`built ${pkg.dir} -> build/${pkg.dir}`)
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
