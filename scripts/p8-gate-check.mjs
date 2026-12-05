#!/usr/bin/env node
/**
 * P8 gate judge (S1 = G1). Runs the machine checks the plan names, appends one
 * `gate line=<PASS|FAIL> name=<N>` line per judgment to the fixed gate log, and
 * then re-reads the log to confirm every required line is present exactly once.
 *
 * Usage:
 *   node scripts/p8-gate-check.mjs --selftest
 *   node scripts/p8-gate-check.mjs --gate g1 --log <path> --shots <dir> --lcov <path> [--since <marker>]
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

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
    execFileSync(cmd[0], cmd.slice(1), { stdio: 'pipe', cwd: resolve(import.meta.dirname, '..') })
    return true
  } catch {
    return false
  }
}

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

/** Machine checks that produce the remaining G1 lines. */
function gateG1(log, shots, lcov, since) {
  const lines = linesOf(log)
  const decisions = []

  decisions.push(['P8-DARK-MD5', gateLineOf(lines, 'P8-DARK-MD5') === 'PASS'])

  decisions.push(['P8-LOCALE-PARITY', run(['corepack', 'pnpm', 'exec', 'vitest', 'run', 'test/ui-locale-keys.test.ts'])])
  decisions.push(['P8-KEY-SHAPE', run(['corepack', 'pnpm', 'exec', 'vitest', 'run', 'test/fleet-watch.test.ts', 'test/fleet-error-pipeline.test.ts', 'test/ui-read.test.ts', 'test/fleet-p6-row.test.ts'])])

  // Freeze: contracts/**, p7-routes.ts and the main package.json exports/files/main keys.
  const changed = execFileSync('git', ['diff', '--name-only', 'origin/main...HEAD'], { encoding: 'utf8' }).split('\n').filter(Boolean)
  const frozen = changed.filter((path) => path.startsWith('contracts/') || path === 'packages/agent-cron-dashboard/src/ui/p7-routes.ts' || path === 'packages/agent-cron-dashboard/package.json')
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

/** One control log plus four negative mutations; passes only if all five behave. */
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
  const cases = [
    ['control', control, true],
    ['missing dark line', control.filter((line) => !line.includes('P8-DARK-MD5')), false],
    ['dark FAIL', control.map((line) => (line.includes('P8-DARK-MD5') ? line.replace('line=PASS', 'line=FAIL') : line)), false],
    ['duplicate key-shape', [...control, 'gate line=PASS name=P8-KEY-SHAPE at=2026-12-05T10:00:01.000+08:00'], false],
    ['dirty tree', control.map((line) => line.replace('dirty=0', 'dirty=1')), false],
  ]
  for (const [name, lines, want] of cases) {
    failures.length = 0
    judgeG1Log(lines, '')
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
if (value('--gate') !== 'g1') {
  console.log('usage: node scripts/p8-gate-check.mjs --gate g1 --log <path> --shots <dir> --lcov <path> [--since <marker>]')
  process.exit(2)
}
const log = value('--log')
const shots = value('--shots')
const decisions = gateG1(log, shots, value('--lcov'), value('--since'))
judgeG1Log(linesOf(log), shots)
process.exit(failures.length === 0 && decisions.every(([, ok]) => ok) ? 0 : 1)
