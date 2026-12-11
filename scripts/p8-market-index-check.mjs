#!/usr/bin/env node
/**
 * G2 market index check (S2): validates `market/index.json` against format 1 of
 * the plugin market index, using the validator that ships inside the dsh global
 * tree (os.homedir + path.join segments; no literal `~`, no new devDependency).
 *
 * It emits two judgment lines, in this order:
 *   gate line=PASS name=P8-GLOBAL-TREE path=<absolute lib path> resolved=<createRequire resolution>
 *   gate line=PASS name=P8-MARKET-PARSE index=market/index.json plugins=<n> source=git commit=<sha> publishTimestamp=<int>
 *
 * The index is read through an absolute `file://` URL (S2 has no production URL
 * yet), so the validator resolves icons relative to that base. S2 checks format
 * only; icon reachability is verified in S3.
 *
 * Usage:
 *   node scripts/p8-market-index-check.mjs [--log <path>] [--global-tree <abs>]
 *   node scripts/p8-market-index-check.mjs --selftest
 */
import { createRequire } from 'node:module'
import { accessSync, appendFileSync, constants, existsSync, readFileSync, statSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = path.resolve(import.meta.dirname, '..')
const INDEX = path.join(ROOT, 'market', 'index.json')
const args = process.argv.slice(2)
const value = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : '')
const LOG = value('--log')

const emit = (line) => {
  console.log(line)
  if (LOG !== '') {
    mkdirSync(path.dirname(LOG), { recursive: true })
    appendFileSync(LOG, `${line}\n`, 'utf8')
  }
}
const at = () => new Date().toISOString()

/** Resolve the validator from the global dsh tree. Reading is `test -r` on the resolved file. */
function loadValidator(globalTree) {
  const libPath = path.join(globalTree, 'node_modules', '@deepseek-ai', 'dsh-plugin-market-index', 'lib', 'index.js')
  let readable = true
  try {
    accessSync(libPath, constants.R_OK)
  } catch {
    readable = false
  }
  if (!readable) {
    emit(`gate line=FAIL name=P8-GLOBAL-TREE path=${libPath} reason=not-readable at=${at()}`)
    return null
  }
  let resolved = ''
  try {
    const require = createRequire(path.join(globalTree, 'package.json'))
    resolved = require.resolve('@deepseek-ai/dsh-plugin-market-index')
  } catch (error) {
    emit(`gate line=FAIL name=P8-GLOBAL-TREE path=${libPath} reason=resolve-failed code=${error.code ?? 'unknown'} at=${at()}`)
    return null
  }
  let size = 0
  try {
    size = statSync(resolved).size
  } catch {
    size = 0
  }
  if (size === 0) {
    emit(`gate line=FAIL name=P8-GLOBAL-TREE path=${libPath} reason=resolved-empty resolved=${resolved} at=${at()}`)
    return null
  }
  emit(`gate line=PASS name=P8-GLOBAL-TREE path=${libPath} resolved=${resolved} bytes=${size} at=${at()}`)
  return { libPath, resolved }
}

const mainManifest = () => JSON.parse(readFileSync(path.join(ROOT, 'packages', 'agent-cron-dashboard', 'package.json'), 'utf8'))
const forgeManifest = () => JSON.parse(readFileSync(path.join(ROOT, 'packages', 'dsh-forge-gitcode', 'package.json'), 'utf8'))

/** Format 1 plus the S2 generator obligations: manifest name/version/engines, repository shape, GitHub raw icon. */
function manifestProblems(parsed) {
  const problems = []
  const manifests = new Map([
    [mainManifest().name, mainManifest()],
    [forgeManifest().name, forgeManifest()],
  ])
  const main = manifests.get('agent-cron-dashboard')
  if (main?.dsh?.client?.platform !== 'web') problems.push('main manifest dsh.client.platform is not "web" (the index describes a web client plugin)')
  const names = parsed.plugins.map((plugin) => plugin.name)
  if (names.length !== manifests.size || [...manifests.keys()].some((name) => !names.includes(name))) {
    problems.push(`index plugins ${JSON.stringify(names)} do not match workspace packages ${JSON.stringify([...manifests.keys()])}`)
  }
  for (const plugin of parsed.plugins) {
    const manifest = manifests.get(plugin.name)
    if (manifest === undefined) {
      problems.push(`${plugin.name}: no matching package manifest`)
      continue
    }
    const version = plugin.versions[0]
    if (version.version !== manifest.version) problems.push(`${plugin.name}: index version ${version.version} != manifest ${manifest.version}`)
    const range = version.engines?.dsh
    if (range !== manifest.engines.dsh) problems.push(`${plugin.name}: index engines.dsh ${JSON.stringify(range)} != manifest ${JSON.stringify(manifest.engines.dsh)}`)
    const repoUrl = manifest.repository.url.replace(/^git\+/, '')
    if (version.source.url !== repoUrl) problems.push(`${plugin.name}: source.url ${version.source.url} is not the repository url minus the git+ prefix (${repoUrl})`)
    if (version.source.path !== manifest.repository.directory) problems.push(`${plugin.name}: source.path ${version.source.path} != repository.directory ${manifest.repository.directory}`)
    const icon = `https://raw.githubusercontent.com/slamdunk111/agent-cron-dashboard/${version.source.commit}/packages/${plugin.name}/icon.svg`
    if (plugin.icon !== icon) problems.push(`${plugin.name}: icon ${plugin.icon} is not the single GitHub raw https form (${icon})`)
  }
  return problems
}

async function main() {
  const globalTree = value('--global-tree') || path.join(os.homedir(), '.npm-global', 'lib', 'node_modules', '@deepseek-ai', 'dsh')
  const found = loadValidator(globalTree)
  if (found === null) return 3
  const { parseMarketIndex } = await import(pathToFileURL(found.resolved).href)

  const indexUrl = pathToFileURL(INDEX).href
  let parsed
  try {
    parsed = parseMarketIndex(JSON.parse(readFileSync(INDEX, 'utf8')), indexUrl)
  } catch (error) {
    emit(`gate line=FAIL name=P8-MARKET-PARSE index=market/index.json indexUrl=${indexUrl} reason="${String(error.path ?? '$')} ${String(error.reason ?? error.message)}" at=${at()}`)
    return 3
  }
  const problems = manifestProblems(parsed)
  if (problems.length > 0) {
    for (const problem of problems) emit(`detail market problem=${problem}`)
    emit(`gate line=FAIL name=P8-MARKET-PARSE index=market/index.json indexUrl=${indexUrl} problems=${problems.length} at=${at()}`)
    return 3
  }
  const version = parsed.plugins[0].versions[0]
  emit(`finding market indexUrl=${indexUrl} format=${parsed.format} plugins=${parsed.plugins.length}`)
  emit(`gate line=PASS name=P8-MARKET-PARSE index=market/index.json plugins=${parsed.plugins.length} source=${version.source.type} commit=${version.source.commit} publishTimestamp=${version.publishTimestamp} at=${at()}`)
  return 0
}

/** One control plus six negative mutations; the control must parse, each mutation must throw. */
async function selftest() {
  const globalTree = value('--global-tree') || path.join(os.homedir(), '.npm-global', 'lib', 'node_modules', '@deepseek-ai', 'dsh')
  const found = loadValidator(globalTree)
  if (found === null) {
    console.log('SELFTEST summary rc=3 (global tree unreachable)')
    return 3
  }
  const { parseMarketIndex } = await import(pathToFileURL(found.resolved).href)
  const indexUrl = pathToFileURL(INDEX).href
  const base = JSON.parse(readFileSync(INDEX, 'utf8'))
  const clone = () => JSON.parse(JSON.stringify(base))
  const cases = [
    ['control', base, true],
    ['format-0', { ...clone(), format: 0 }, false],
    ['title-missing', { ...clone(), title: undefined }, false],
    ['source-git-plus-prefix', (() => { const v = clone(); for (const p of v.plugins) p.versions[0].source.url = `git+${p.versions[0].source.url}`; return v })(), false],
    ['publishTimestamp-float', (() => { const v = clone(); for (const p of v.plugins) p.versions[0].publishTimestamp += 0.5; return v })(), false],
    ['icon-data-url', (() => { const v = clone(); v.plugins[0].icon = 'data:text/plain;base64,AAAA'; return v })(), false],
    ['icon-relative', (() => { const v = clone(); v.plugins[0].icon = 'icon.svg'; return v })(), false],
  ]
  let rc = 0
  for (const [name, doc, want] of cases) {
    let ok
    try {
      parseMarketIndex(doc, indexUrl)
      ok = true
    } catch {
      ok = false
    }
    console.log(`SELFTEST ${ok === want ? 'PASS' : 'FAIL'} case=${name} parsed=${ok} want=${want}`)
    if (ok !== want) rc = 1
  }
  console.log(`SELFTEST summary rc=${rc}`)
  return rc
}

if (args.includes('--selftest')) {
  process.exit(await selftest())
}
if (!existsSync(INDEX)) {
  emit(`gate line=FAIL name=P8-MARKET-PARSE index=market/index.json reason=missing at=${at()}`)
  process.exit(3)
}
process.exit(await main())
