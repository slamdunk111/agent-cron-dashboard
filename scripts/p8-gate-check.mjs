#!/usr/bin/env node
/**
 * P8 gate judge. Runs the machine checks the plan names, writes one
 * `gate line=<PASS|FAIL> name=<N>` line per judgment to the fixed gate log, and
 * then re-reads the log to confirm every required line is present exactly once
 * and that the single closing line is `EXIT rc=`.
 *
 * Usage:
 *   node scripts/p8-gate-check.mjs --selftest
 *   node scripts/p8-gate-check.mjs --gate g1 --log <path> --shots <dir> --lcov <path> [--since <marker>]
 *   node scripts/p8-gate-check.mjs --gate g2 [--log <path>] [--global-tree <abs>] [--lcov <path>] [--report <path>] [--ledger <path>]
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import os from 'node:os'
import path from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const failures = []
const note = (ok, text) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${text}`)
  if (!ok) failures.push(text)
}

const linesOf = (path) => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter((line) => line.length > 0) : [])
const field = (line, key) => ((new RegExp(`${key}=([^ ]+)`).exec(line) ?? [])[1] ?? '')
const gateLineOf = (lines, name) => {
  const rows = lines.filter((line) => line.startsWith('gate line=') && field(line, 'name') === name)
  return rows.length === 1 ? field(rows[0], 'line') : `ambiguous(${rows.length})`
}
const md5 = (path) => createHash('md5').update(readFileSync(path)).digest('hex')
const run = (cmd) => {
  try {
    execFileSync(cmd[0], cmd.slice(1), { stdio: 'pipe', cwd: ROOT })
    return true
  } catch {
    return false
  }
}
const at = () => new Date().toISOString()

/** G1 log shape: every required judgment line present exactly once as PASS, a clean head, and shots. */
function judgeG1Log(lines, shots) {
  note(lines.length > 0, 'log not empty')
  note(lines.some((line) => line.startsWith('run head=') && /dirty=0/.test(line)), 'run head=… dirty=0 line present')
  const required = ['P8-DARK-MD5', 'P8-LOCALE-PARITY', 'P8-KEY-SHAPE', 'P8-FREEZE-CLEAN', 'P8-LCOV-FRESH']
  for (const name of required) note(gateLineOf(lines, name) === 'PASS', `gate ${name} PASS exactly once`)
  const darkAssert = lines.find((line) => line.startsWith('ui dom assert=dark-mode '))
  note(darkAssert !== undefined && field(darkAssert, 'verdict') === 'PASS', 'dark-mode DOM assertion PASS')
  if (shots !== '' && existsSync(shots)) {
    for (const name of ['p8-fleet-light.png', 'p8-fleet-dark.png']) {
      note(existsSync(resolve(shots, name)), `${name} present`)
    }
    if (existsSync(resolve(shots, 'p8-fleet-light.png')) && existsSync(resolve(shots, 'p8-fleet-dark.png'))) {
      note(md5(resolve(shots, 'p8-fleet-light.png')) !== md5(resolve(shots, 'p8-fleet-dark.png')), 'the two new shots differ (md5)')
    }
  }
}

/** G2 log shape: head binding, the seven judgment lines PASS exactly once, and one closing EXIT rc=0. */
function judgeG2Log(lines) {
  note(lines.length > 0, 'log not empty')
  note(lines.some((line) => line.startsWith('run head=') && /dirty=0/.test(line)), 'run head=… dirty=0 line present')
  const required = ['P8-GLOBAL-TREE', 'P8-MARKET-PARSE', 'P8-BUILD-RESIDUE', 'P8-PACK-FILES', 'P8-LIB-VERDICT', 'P8-FREEZE-CLEAN', 'P8-LCOV-FRESH']
  const globalTree = lines.find((line) => line.startsWith('gate line=') && field(line, 'name') === 'P8-GLOBAL-TREE')
  note(globalTree !== undefined && field(globalTree, 'path') !== '', 'P8-GLOBAL-TREE carries the resolved absolute path')
  for (const name of required) note(gateLineOf(lines, name) === 'PASS', `gate ${name} PASS exactly once`)
  const exits = lines.filter((line) => line.startsWith('EXIT rc='))
  note(exits.length === 1, 'exactly one EXIT rc= line')
  note(lines.length > 0 && lines[lines.length - 1].startsWith('EXIT rc='), 'EXIT rc= is the last line')
}

/** Machine checks that produce the remaining G1 lines. */
function gateG1(log, shots, lcov, since) {
  const lines = linesOf(log)
  const decisions = []

  decisions.push(['P8-DARK-MD5', gateLineOf(lines, 'P8-DARK-MD5') === 'PASS'])

  decisions.push(['P8-LOCALE-PARITY', run(['corepack', 'pnpm', 'exec', 'vitest', 'run', 'test/ui-locale-keys.test.ts'])])
  decisions.push(['P8-KEY-SHAPE', run(['corepack', 'pnpm', 'exec', 'vitest', 'run', 'test/fleet-watch.test.ts', 'test/fleet-error-pipeline.test.ts', 'test/ui-read.test.ts', 'test/fleet-p6-row.test.ts'])])

  // Freeze: contracts/**, p7-routes.ts and the main package.json exports/files/main keys.
  const changed = execFileSync('git', ['diff', '--name-only', 'origin/main...HEAD'], { encoding: 'utf8' }).split('\n').filter(Boolean)
  const frozen = changed.filter((entry) => entry.startsWith('contracts/') || entry === 'packages/agent-cron-dashboard/src/ui/p7-routes.ts' || entry === 'packages/agent-cron-dashboard/package.json')
  const baselineManifest = JSON.parse(execFileSync('git', ['show', 'origin/main:packages/agent-cron-dashboard/package.json'], { encoding: 'utf8' }))
  const headManifest = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', 'packages/agent-cron-dashboard/package.json'), 'utf8'))
  const keyDrift = ['exports', 'files', 'main'].filter((key) => JSON.stringify(baselineManifest[key]) !== JSON.stringify(headManifest[key]))
  decisions.push(['P8-FREEZE-CLEAN', frozen.length === 0 && keyDrift.length === 0])

  const fresh = existsSync(lcov) && statSync(lcov).size > 0 && existsSync(since) && statSync(lcov).mtimeMs >= statSync(since).mtimeMs
  decisions.push(['P8-LCOV-FRESH', fresh])

  const current = lines.filter((line) => !(line.startsWith('gate line=') && ['P8-DARK-MD5', 'P8-LOCALE-PARITY', 'P8-KEY-SHAPE', 'P8-FREEZE-CLEAN', 'P8-LCOV-FRESH'].includes(field(line, 'name'))))
  for (const [name, ok] of decisions) {
    current.push(`gate line=${ok ? 'PASS' : 'FAIL'} name=${name} at=${new Date().toISOString()}`)
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`)
    if (!ok) failures.push(name)
  }
  writeFileSync(log, current.join('\n') + '\n', 'utf8')
  return decisions
}

/** Convert one npm `files` glob into an anchored regexp (`**` spans zero or more path segments). */
function globToRegExp(pattern) {
  const segments = pattern.split('/')
  let body = ''
  segments.forEach((segment, index) => {
    if (segment === '**') {
      body += '(?:[^/]+/)*'
      if (index === segments.length - 1) body = body.slice(0, -1)
      return
    }
    const escaped = segment.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/[?]/g, '[^/]').replace(/[*]/g, '[^/]*')
    body += escaped + (index < segments.length - 1 ? '/' : '')
  })
  return new RegExp(`^${body}$`)
}

const packList = (packageDir) => {
  const output = execFileSync('npm', ['pack', '--dry-run', '--json'], { cwd: packageDir, encoding: 'utf8', stdio: 'pipe' })
  return JSON.parse(output)[0].files.map((file) => file.path)
}

/** P8-PACK-FILES: entries ⊆ (files globs ∪ package.json/LICENSE/README.md); every named files entry in seat; LICENSE packed. */
function packFiles() {
  const problems = []
  const summary = []
  for (const dir of ['packages/agent-cron-dashboard', 'packages/dsh-forge-gitcode']) {
    const packageDir = resolve(ROOT, dir)
    const manifest = JSON.parse(readFileSync(resolve(packageDir, 'package.json'), 'utf8'))
    const entries = packList(packageDir)
    const globs = (manifest.files ?? []).map(globToRegExp)
    const defaults = ['package.json', 'LICENSE', 'README.md']
    const diff = entries.filter((entry) => !defaults.includes(entry) && !globs.some((glob) => glob.test(entry)))
    if (diff.length > 0) problems.push(`${manifest.name}: pack entries outside files whitelist: ${diff.join(',')}`)
    if (!entries.includes('LICENSE')) problems.push(`${manifest.name}: pack list has no LICENSE`)
    if (!entries.includes('README.md')) problems.push(`${manifest.name}: pack list has no README.md`)
    for (const entry of manifest.files ?? []) {
      if (!entry.includes('*')) {
        if (!existsSync(resolve(packageDir, entry))) problems.push(`${manifest.name}: whitelist entry ${entry} is missing on disk`)
      } else if (!entries.some((packed) => globToRegExp(entry).test(packed))) {
        problems.push(`${manifest.name}: whitelist glob ${entry} matches nothing in the pack list`)
      }
    }
    summary.push(`${manifest.name}=${entries.length}`)
  }
  return { ok: problems.length === 0, problems, summary }
}

const listBuild = () => {
  const top = existsSync(resolve(ROOT, 'build')) ? readdirSync(resolve(ROOT, 'build')).sort() : []
  const packages = top.includes('packages') ? readdirSync(resolve(ROOT, 'build', 'packages')).sort() : []
  return `${top.join(',')}:[${packages.join(',')}]`
}

/** P8-LIB-VERDICT: the form-factor report carries both pack facts, the clean-profile failure, the bundle fact, and the D-06 submission, registered in the ledger. */
function libVerdict(reportPath, ledgerPath) {
  if (!existsSync(reportPath)) return { ok: false, missing: ['report'] }
  const report = readFileSync(reportPath, 'utf8')
  const ledger = existsSync(ledgerPath) ? readFileSync(ledgerPath, 'utf8') : ''
  const missing = []
  if (!/## ① .*npm pack/.test(report) || !/pack entries=/.test(report)) missing.push('pack-measurement')
  if (!/ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING/.test(report)) missing.push('clean-profile-failure')
  if (!/BUNDLE-LOADED/.test(report)) missing.push('bundle-measurement')
  if (!/repository\.directory/.test(report) || !/path:\/packages\//.test(report)) missing.push('repository-vs-path')
  if (!/D-06/.test(report) || !/待 owner 裁定/.test(report)) missing.push('d06-submission')
  if (!ledger.includes('p8-repo-form-factor.md')) missing.push('ledger-registration:report-path')
  if (!/D-06/.test(ledger)) missing.push('ledger-registration:d06')
  return { ok: missing.length === 0, missing }
}

/** Freeze: contracts/**, p7-routes.ts and the main package.json exports/files/main keys. */
function freezeClean() {
  const changed = execFileSync('git', ['diff', '--name-only', 'origin/main...HEAD'], { encoding: 'utf8' }).split('\n').filter(Boolean)
  const frozen = changed.filter((entry) => entry.startsWith('contracts/') || entry === 'packages/agent-cron-dashboard/src/ui/p7-routes.ts' || entry === 'packages/agent-cron-dashboard/package.json')
  const baseline = JSON.parse(execFileSync('git', ['show', 'origin/main:packages/agent-cron-dashboard/package.json'], { encoding: 'utf8' }))
  const head = JSON.parse(readFileSync(resolve(ROOT, 'packages/agent-cron-dashboard/package.json'), 'utf8'))
  const drift = ['exports', 'files', 'main'].filter((key) => JSON.stringify(baseline[key]) !== JSON.stringify(head[key]))
  return { ok: frozen.length === 0 && drift.length === 0, frozen, drift }
}

/** G3 auth shape: four fields, the registered sha256, and the scope of the steps actually executed. */
function authCheck(authPath, ledgerPath, steps) {
  if (!existsSync(authPath)) return { ok: false, missing: ['authorization-s3.json'] }
  const raw = readFileSync(authPath)
  const sha = createHash('sha256').update(raw).digest('hex')
  let doc
  try {
    doc = JSON.parse(raw.toString('utf8'))
  } catch {
    return { ok: false, missing: ['json'] }
  }
  const missing = []
  if (typeof doc.ownerQuote !== 'string' || doc.ownerQuote.trim() === '') missing.push('ownerQuote')
  if (typeof doc.authorizedAt !== 'string' || Number.isNaN(Date.parse(doc.authorizedAt))) missing.push('authorizedAt')
  if (!['i', 'ii', 'iii'].includes(doc.d06Choice)) missing.push('d06Choice')
  if (!Array.isArray(doc.scope)) missing.push('scope')
  for (const step of steps) if (!(Array.isArray(doc.scope) && doc.scope.includes(step))) missing.push(`scope:${step}`)
  const ledger = existsSync(ledgerPath) ? readFileSync(ledgerPath, 'utf8') : ''
  const registered = new RegExp(`authorization-s3\\.json[^\\n]*sha256=${sha}`).test(ledger)
  if (!registered) missing.push('ledger-sha256')
  return { ok: missing.length === 0, missing, sha, doc }
}

/** G3 log shape: auth first after the run lines, both installs applied, the inspect lines, freeze, one EXIT. */
function judgeG3Log(lines) {
  note(lines.length > 0, 'log not empty')
  note(lines.some((line) => line.startsWith('run head=') && /dirty=0/.test(line)), 'run head=… dirty=0 line present')
  note(gateLineOf(lines, 'P8-AUTH-S3') === 'PASS', 'gate P8-AUTH-S3 PASS exactly once')
  const authIndex = lines.findIndex((line) => line.startsWith('gate line=') && field(line, 'name') === 'P8-AUTH-S3')
  note(authIndex === lines.findIndex((line) => line.startsWith('gate line=')), 'P8-AUTH-S3 is the first judgment line')
  note(gateLineOf(lines, 'P8-FREEZE-CLEAN') === 'PASS', 'gate P8-FREEZE-CLEAN PASS exactly once')
  for (const pkg of ['agent-cron-dashboard', 'dsh-forge-gitcode']) {
    const applied = lines.filter((line) => line.startsWith('gate line=') && field(line, 'name') === 'P8-INSTALL-BUNDLE' && field(line, 'package') === pkg)
    note(applied.length === 1 && field(applied[0], 'application') === 'applied', `install_bundle ${pkg} applied exactly once`)
  }
  for (const pkg of ['agent-cron-dashboard', 'dsh-forge-gitcode']) {
    const inspected = lines.filter((line) => line.startsWith('gate line=') && field(line, 'name') === 'P8-CORDIS-INSPECT' && field(line, 'package') === pkg)
    note(inspected.length === 1 && Number(field(inspected[0], 'total')) > 0, `cordis_inspect_query ${pkg} new entries present`)
  }
  const exits = lines.filter((line) => line.startsWith('EXIT rc='))
  note(exits.length === 1, 'exactly one EXIT rc= line')
  note(lines.length > 0 && lines[lines.length - 1].startsWith('EXIT rc='), 'EXIT rc= is the last line')
}

/** G3 orchestration in two phases: `auth` writes the first judgment line; `final` transcribes the probe and freezes. */
function gateG3(log, authPath, ledgerPath, probePath, phase) {
  const lines = linesOf(log)
  const append = (line) => {
    lines.push(line)
    writeFileSync(log, lines.join('\n') + '\n', 'utf8')
  }
  const auth = authCheck(authPath, ledgerPath, ['install'])
  if (phase === 'auth') {
    const detail = auth.ok ? '' : ` missing=${auth.missing.join(',')}`
    append(`gate line=${auth.ok ? 'PASS' : 'FAIL'} name=P8-AUTH-S3 sha256=${(auth.sha ?? '').slice(0, 12)} scope=${(auth.doc?.scope ?? []).join(',')} d06=${auth.doc?.d06Choice ?? ''} authorizedAt=${auth.doc?.authorizedAt ?? ''} steps=install${detail} at=${at()}`)
    if (!auth.ok) failures.push(`P8-AUTH-S3:${auth.missing.join(',')}`)
    console.log(`${auth.ok ? 'PASS' : 'FAIL'} P8-AUTH-S3`)
    return auth.ok ? 0 : 1
  }

  // Final phase: transcribe the E2E-3 probe, then freeze, then close the log.
  const keeps = lines.filter((line) => !(line.startsWith('gate line=') && ['P8-FREEZE-CLEAN', 'P8-INSTALL-BUNDLE', 'P8-CORDIS-INSPECT'].includes(field(line, 'name'))))
  lines.length = 0
  lines.push(...keeps)
  let probe = null
  if (existsSync(probePath)) {
    try {
      probe = JSON.parse(readFileSync(probePath, 'utf8'))
    } catch {
      probe = null
    }
  }
  if (probe === null || probe.ok !== true) {
    lines.push(`detail probe missing-or-failed path=${path.basename(probePath)} stage=${probe?.stage ?? 'absent'}`)
    failures.push('P8-E2E-3')
  } else {
    for (const install of probe.installs ?? []) {
      const pkg = path.basename(install.target)
      lines.push(`gate line=${install.application === 'applied' ? 'PASS' : 'FAIL'} name=P8-INSTALL-BUNDLE package=${pkg} target=${install.target} application=${install.application} changed=${install.changed} bundle=${install.bundle ?? 'none'} version=${install.version ?? 'none'} at=${at()}`)
      if (install.application !== 'applied') failures.push(`P8-INSTALL-BUNDLE:${pkg}`)
    }
    for (const [pkg, page] of Object.entries(probe.after ?? {})) {
      const states = (page.entries ?? []).map((entry) => `${entry.id}:${entry.status}`).join('|')
      lines.push(`gate line=${page.total > 0 ? 'PASS' : 'FAIL'} name=P8-CORDIS-INSPECT package=${pkg} platform=host provider=Config method=listConfigs total=${page.total} entries=${states} at=${at()}`)
      if (!(page.total > 0)) failures.push(`P8-CORDIS-INSPECT:${pkg}`)
    }
  }
  const freeze = freezeClean()
  for (const entry of freeze.frozen) lines.push(`detail freeze touched=${entry}`)
  for (const key of freeze.drift) lines.push(`detail freeze key-drift=${key}`)
  lines.push(`gate line=${freeze.ok ? 'PASS' : 'FAIL'} name=P8-FREEZE-CLEAN frozen=${freeze.frozen.length} keyDrift=${freeze.drift.length} at=${at()}`)
  if (!freeze.ok) failures.push('P8-FREEZE-CLEAN')

  judgeG3Log([...lines, 'EXIT rc=0'])
  lines.push(`EXIT rc=${failures.length === 0 ? 0 : 1}`)
  writeFileSync(log, lines.join('\n') + '\n', 'utf8')
  return failures.length === 0 ? 0 : 1
}

/** Runs a command, streaming its combined output into the log lines. */
function runLogged(lines, cmd, options = {}) {
  lines.push(`$ ${cmd.join(' ')}`)
  let output = ''
  let rc = 0
  try {
    output = execFileSync(cmd[0], cmd.slice(1), { cwd: options.cwd ?? ROOT, encoding: 'utf8', stdio: 'pipe', maxBuffer: 64 * 1024 * 1024 })
  } catch (error) {
    rc = typeof error.status === 'number' ? error.status : 1
    output = `${error.stdout ?? ''}${error.stderr ?? ''}` || String(error.message)
  }
  for (const line of output.split('\n')) if (line.length > 0) lines.push(line)
  return rc
}

/** G2 orchestration: head, market index, build residue, pack files, lib verdict, freeze, fresh lcov, one EXIT. */
function gateG2(log, globalTree, lcov, report, ledger) {
  const lines = []
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()
  const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim()
  lines.push(`run head=${head} branch=${branch} dirty=${dirty.split('\n').filter(Boolean).length}`)
  lines.push(`run command=${process.execPath} ${process.argv.slice(1).join(' ')}`)
  lines.push(`run started=${at()}`)
  console.log(lines.join('\n'))

  // 1. Global tree + market index (the checker emits both judgment lines).
  const checker = runLogged(lines, [process.execPath, 'scripts/p8-market-index-check.mjs', '--global-tree', globalTree])
  if (checker !== 0) {
    lines.push(`detail market checker rc=${checker}`)
    failures.push('P8-MARKET-PARSE')
  }

  // 2. Build residue: read `ls build`, rebuild, read it again.
  const before = listBuild()
  const rebuild = runLogged(lines, ['node', 'scripts/build-bundles.mjs'])
  const after = listBuild()
  const expected = new Set(['agent-cron-dashboard', 'dsh-forge-gitcode'])
  const afterPackages = after.slice(after.indexOf('[') + 1, -1).split(',').filter(Boolean)
  const unexpected = afterPackages.filter((name) => !expected.has(name))
  const residueOk = rebuild === 0 && unexpected.length === 0
  lines.push(`gate line=${residueOk ? 'PASS' : 'FAIL'} name=P8-BUILD-RESIDUE before=${before} after=${after} differ=${unexpected.length === 0 ? 'none' : unexpected.join(',')} rebuild=rc${rebuild} at=${at()}`)

  // 3. Pack files.
  let packs = { ok: false, problems: ['pack list failed'], summary: [] }
  try {
    packs = packFiles()
  } catch (error) {
    packs.problems = [String(error.message).split('\n')[0]]
  }
  for (const problem of packs.problems) lines.push(`detail pack problem=${problem}`)
  lines.push(`gate line=${packs.ok ? 'PASS' : 'FAIL'} name=P8-PACK-FILES packages=2 entries=${packs.summary.join(' ')} license=${packs.ok ? 2 : '?'} diff=${packs.ok ? 'none' : packs.problems.length} at=${at()}`)

  // 4. Lib verdict (form-factor report + D-06 submission in the ledger).
  const verdict = libVerdict(report, ledger)
  for (const missing of verdict.missing ?? []) lines.push(`detail lib-verdict missing=${missing}`)
  lines.push(`gate line=${verdict.ok ? 'PASS' : 'FAIL'} name=P8-LIB-VERDICT report=${path.basename(report)} pack=2 install=recorded d06=${verdict.ok ? 'reported' : 'missing'} at=${at()}`)

  // 5. Freeze.
  const freeze = freezeClean()
  for (const entry of freeze.frozen) lines.push(`detail freeze touched=${entry}`)
  for (const key of freeze.drift) lines.push(`detail freeze key-drift=${key}`)
  lines.push(`gate line=${freeze.ok ? 'PASS' : 'FAIL'} name=P8-FREEZE-CLEAN frozen=${freeze.frozen.length} keyDrift=${freeze.drift.length} at=${at()}`)

  // 6. Fresh lcov inside this gate run: delete, regenerate, judge freshness.
  mkdirSync(resolve(ROOT, 'coverage'), { recursive: true })
  const startedAt = Date.now()
  rmSync(lcov, { force: true })
  const rcTests = runLogged(lines, ['corepack', 'pnpm', 'exec', 'vitest', 'run', '--coverage', '--coverage.reporter=lcov'])
  const coverageText = lines.slice(-160).join('\n').replace(/\x1b\[[0-9;]*m/g, '')
  const total = (/Tests\s+([0-9]+)\s+passed/.exec(coverageText) ?? [])[1] ?? '0'
  const skipped = (/([0-9]+) skipped/.exec(coverageText) ?? [])[1] ?? '0'
  lines.push(`tests total=${total} skipped=${skipped} rc=${rcTests} at=${at()}`)
  const rcCoverageGate = runLogged(lines, ['node', 'scripts/p2-coverage-gate.mjs', '--lcov', 'coverage/lcov.info', '--scope', 'client/messages.ts', '--scope', 'src/fleet/event-key.ts', '--scope', 'src/fleet/fleet-watch.ts'])
  const fresh = existsSync(lcov) && statSync(lcov).size > 0 && statSync(lcov).mtimeMs >= startedAt && rcTests === 0
  lines.push(`gate line=${fresh ? 'PASS' : 'FAIL'} name=P8-LCOV-FRESH lcov=coverage/lcov.info bytes=${existsSync(lcov) ? statSync(lcov).size : 0} rc=${rcTests} coverageGate=rc${rcCoverageGate} at=${at()}`)
  for (const [name, ok] of [['P8-BUILD-RESIDUE', residueOk], ['P8-PACK-FILES', packs.ok], ['P8-LIB-VERDICT', verdict.ok], ['P8-FREEZE-CLEAN', freeze.ok], ['P8-LCOV-FRESH', fresh]]) {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`)
    if (!ok) failures.push(name)
  }

  lines.push(`EXIT rc=${failures.length === 0 ? 0 : 1}`)
  mkdirSync(path.dirname(log), { recursive: true })
  writeFileSync(log, lines.join('\n') + '\n', 'utf8')
  judgeG2Log(linesOf(log))
  return failures.length === 0 ? 0 : 1
}

/** One control log plus mutations; passes only if every case behaves. */
function selftest() {
  const control = [
    'run head=deadbeef branch=work/p8-release dirty=0',
    'ui dom assert=dark-mode verdict=PASS detail=body background rgb(1) -> rgb(2)',
    'gate line=PASS name=P8-DARK-MD5 at=2026-12-05T10:00:00.000+08:00',
    'gate line=PASS name=P8-LOCALE-PARITY at=2026-12-05T10:00:00.000+08:00',
    'gate line=PASS name=P8-KEY-SHAPE at=2026-12-05T10:00:00.000+08:00',
    'gate line=PASS name=P8-FREEZE-CLEAN at=2026-12-05T10:00:00.000+08:00',
    'gate line=PASS name=P8-LCOV-FRESH at=2026-12-05T10:00:00.000+08:00',
    'EXIT rc=0',
  ]
  const g2Control = [
    'run head=deadbeef branch=work/p8-release dirty=0',
    'gate line=PASS name=P8-GLOBAL-TREE path=/home/x/.npm-global/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-plugin-market-index/lib/index.js at=2026-12-05T10:00:00.000+08:00',
    'gate line=PASS name=P8-MARKET-PARSE index=market/index.json plugins=2 source=git commit=deadbeef at=2026-12-05T10:00:00.000+08:00',
    'gate line=PASS name=P8-BUILD-RESIDUE before=packages:[a,b] after=packages:[a,b] differ=none at=2026-12-05T10:00:00.000+08:00',
    'gate line=PASS name=P8-PACK-FILES packages=2 entries=a=55 b=12 license=2 diff=none at=2026-12-05T10:00:00.000+08:00',
    'gate line=PASS name=P8-LIB-VERDICT report=p8-repo-form-factor.md pack=2 install=recorded d06=reported at=2026-12-05T10:00:00.000+08:00',
    'gate line=PASS name=P8-FREEZE-CLEAN frozen=0 keyDrift=0 at=2026-12-05T10:00:00.000+08:00',
    'gate line=PASS name=P8-LCOV-FRESH lcov=coverage/lcov.info bytes=1 rc=0 at=2026-12-05T10:00:00.000+08:00',
    'EXIT rc=0',
  ]
  const g3Control = [
    'run head=deadbeef branch=work/p8-release dirty=0',
    'gate line=PASS name=P8-AUTH-S3 sha256=deadbeef1234 scope=tag,submit,install,merge d06=iii authorizedAt=2026-12-05T06:11:33Z steps=install at=2026-12-05T10:00:00.000+08:00',
    'gate line=PASS name=P8-INSTALL-BUNDLE package=agent-cron-dashboard target=/x application=applied changed=true bundle=agent-cron-dashboard version=0.1.0 at=2026-12-05T10:00:00.000+08:00',
    'gate line=PASS name=P8-INSTALL-BUNDLE package=dsh-forge-gitcode target=/y application=applied changed=true bundle=dsh-forge-gitcode version=0.1.0 at=2026-12-05T10:00:00.000+08:00',
    'gate line=PASS name=P8-CORDIS-INSPECT package=agent-cron-dashboard platform=host provider=Config method=listConfigs total=1 entries=a:schema at=2026-12-05T10:00:00.000+08:00',
    'gate line=PASS name=P8-CORDIS-INSPECT package=dsh-forge-gitcode platform=host provider=Config method=listConfigs total=1 entries=b:schema at=2026-12-05T10:00:00.000+08:00',
    'gate line=PASS name=P8-FREEZE-CLEAN frozen=0 keyDrift=0 at=2026-12-05T10:00:00.000+08:00',
    'EXIT rc=0',
  ]
  const cases = [
    ['control g1', control, true, judgeG1Log, ''],
    ['missing dark line', control.filter((line) => !line.includes('P8-DARK-MD5')), false, judgeG1Log, ''],
    ['dark FAIL', control.map((line) => (line.includes('P8-DARK-MD5') ? line.replace('line=PASS', 'line=FAIL') : line)), false, judgeG1Log, ''],
    ['duplicate key-shape', [...control, 'gate line=PASS name=P8-KEY-SHAPE at=2026-12-05T10:00:01.000+08:00'], false, judgeG1Log, ''],
    ['dirty tree', control.map((line) => line.replace('dirty=0', 'dirty=1')), false, judgeG1Log, ''],
    ['control g2', g2Control, true, judgeG2Log, undefined],
    ['g2 missing market line', g2Control.filter((line) => !line.includes('P8-MARKET-PARSE')), false, judgeG2Log, undefined],
    ['g2 pack FAIL', g2Control.map((line) => (line.includes('P8-PACK-FILES') ? line.replace('line=PASS', 'line=FAIL') : line)), false, judgeG2Log, undefined],
    ['g2 duplicate residue', [...g2Control, 'gate line=PASS name=P8-BUILD-RESIDUE at=2026-12-05T10:00:01.000+08:00'], false, judgeG2Log, undefined],
    ['g2 no EXIT', g2Control.filter((line) => !line.startsWith('EXIT rc=')), false, judgeG2Log, undefined],
    ['g2 EXIT not last', [...g2Control, 'detail trailing'], false, judgeG2Log, undefined],
    ['g2 dirty tree', g2Control.map((line) => line.replace('dirty=0', 'dirty=1')), false, judgeG2Log, undefined],
    ['control g3', g3Control, true, judgeG3Log, undefined],
    ['g3 auth FAIL', g3Control.map((line) => (line.includes('P8-AUTH-S3') ? line.replace('line=PASS', 'line=FAIL') : line)), false, judgeG3Log, undefined],
    ['g3 auth not first', [g3Control[0], g3Control[1].replace('P8-AUTH-S3', 'P8-AUTH-S3X'), g3Control[2], g3Control[1], ...g3Control.slice(3)], false, judgeG3Log, undefined],
    ['g3 install not applied', g3Control.map((line) => (line.includes('P8-INSTALL-BUNDLE package=agent-cron-dashboard') ? line.replace('application=applied', 'application=failed') : line)), false, judgeG3Log, undefined],
    ['g3 empty inspect', g3Control.map((line) => (line.includes('P8-CORDIS-INSPECT package=dsh-forge-gitcode') ? line.replace('total=1', 'total=0') : line)), false, judgeG3Log, undefined],
    ['g3 no EXIT', g3Control.filter((line) => !line.startsWith('EXIT rc=')), false, judgeG3Log, undefined],
  ]
  for (const [name, lines, want, judge, shotsArg] of cases) {
    failures.length = 0
    judge(lines, shotsArg)
    const verdict = failures.length === 0
    console.log(`SELFTEST ${verdict === want ? 'PASS' : 'FAIL'} case=${name} verdict=${verdict} want=${want}`)
    if (verdict !== want) process.exitCode = 1
  }
  return process.exitCode ?? 0
}

const args = process.argv.slice(2)
if (args.includes('--selftest')) {
  const rc = selftest()
  console.log(`SELFTEST summary rc=${rc}`)
  process.exit(rc)
}
const value = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : '')
const gate = value('--gate')

if (gate === 'g1') {
  const log = value('--log')
  const shots = value('--shots')
  const decisions = gateG1(log, shots, value('--lcov'), value('--since'))
  judgeG1Log(linesOf(log), shots)
  process.exit(failures.length === 0 && decisions.every(([, ok]) => ok) ? 0 : 1)
}
if (gate === 'g2') {
  const log = value('--log') || resolve(ROOT, '.omo/evidence/p8-master/logs/p8-g2.log')
  const globalTree = value('--global-tree') || path.join(os.homedir(), '.npm-global/lib/node_modules/@deepseek-ai/dsh')
  const lcov = value('--lcov') || resolve(ROOT, 'coverage/lcov.info')
  const report = value('--report') || resolve(ROOT, '.omo/evidence/p8-master/p8-repo-form-factor.md')
  const ledger = value('--ledger') || resolve(ROOT, '.omo/evidence/p8-master/台账.md')
  process.exit(gateG2(log, globalTree, lcov, report, ledger))
}
if (gate === 'g3') {
  const log = value('--log') || resolve(ROOT, '.omo/evidence/p8-master/logs/p8-g3.log')
  const authPath = value('--auth') || resolve(ROOT, '.omo/evidence/p8-master/authorization-s3.json')
  const ledger = value('--ledger') || resolve(ROOT, '.omo/evidence/p8-master/台账.md')
  const probe = value('--probe')
  const phase = value('--phase') || 'final'
  mkdirSync(path.dirname(log), { recursive: true })
  if (!existsSync(log)) writeFileSync(log, '', 'utf8')
  process.exit(gateG3(log, authPath, ledger, probe, phase))
}
console.log('usage: node scripts/p8-gate-check.mjs --selftest | --gate g1 … | --gate g2 … | --gate g3 --auth <path> [--phase auth|final]')
process.exit(2)
